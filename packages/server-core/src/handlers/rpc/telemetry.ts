import {
  RPC_CHANNELS,
  type DailyTelemetryPoint,
  type ModelTelemetryRow,
  type Session,
  type SessionTelemetryRow,
  type WorkspaceTelemetrySummary,
} from '@craft-agent/shared/protocol'
import { getWorkspaceByNameOrId } from '@craft-agent/shared/config'
import type { RpcServer } from '@craft-agent/server-core/transport'
import type { HandlerDeps } from '../handler-deps'
import {
  formatLedgerDate,
  loadDailyUsageLedger,
  type DailyLedgerBucket,
} from '../../services/usage-ledger'

export const HANDLED_CHANNELS = [RPC_CHANNELS.telemetry.GET_SUMMARY] as const

/** USD per 1M tokens reference pricing table for known model families. */
export interface ModelPricing {
  inputPer1M: number
  outputPer1M: number
  cacheReadPer1M: number
  cacheWritePer1M: number
}

const KNOWN_MODEL_PRICING: Array<{ pattern: RegExp; pricing: ModelPricing }> = [
  // Claude 4 / 3.5 / 3.7 families
  { pattern: /claude[-_.]?(?:opus|4[-_.]?opus|opus[-_.]?4)/i, pricing: { inputPer1M: 15, outputPer1M: 75, cacheReadPer1M: 1.5, cacheWritePer1M: 18.75 } },
  { pattern: /claude[-_.]?(?:sonnet|3\.5[-_.]?sonnet|3\.7[-_.]?sonnet|4[-_.]?sonnet|sonnet[-_.]?4)/i, pricing: { inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 } },
  { pattern: /claude[-_.]?(?:haiku|3\.5[-_.]?haiku|4[-_.]?haiku|haiku[-_.]?4)/i, pricing: { inputPer1M: 0.8, outputPer1M: 4, cacheReadPer1M: 0.08, cacheWritePer1M: 1 } },
  // OpenAI GPT-5 / GPT-4 / o-series
  { pattern: /\bgpt-5(?:\.\d+)?-mini\b/i, pricing: { inputPer1M: 0.25, outputPer1M: 2, cacheReadPer1M: 0.025, cacheWritePer1M: 0.25 } },
  { pattern: /\bgpt-5(?:\.\d+)?(?:-codex)?\b/i, pricing: { inputPer1M: 2.5, outputPer1M: 10, cacheReadPer1M: 0.25, cacheWritePer1M: 2.5 } },
  { pattern: /\bgpt-4\.1-mini\b/i, pricing: { inputPer1M: 0.4, outputPer1M: 1.6, cacheReadPer1M: 0.1, cacheWritePer1M: 0.4 } },
  { pattern: /\bgpt-4\.1\b/i, pricing: { inputPer1M: 2, outputPer1M: 8, cacheReadPer1M: 0.5, cacheWritePer1M: 2 } },
  { pattern: /\bgpt-4o-mini\b/i, pricing: { inputPer1M: 0.15, outputPer1M: 0.6, cacheReadPer1M: 0.075, cacheWritePer1M: 0.15 } },
  { pattern: /\bgpt-4o\b/i, pricing: { inputPer1M: 2.5, outputPer1M: 10, cacheReadPer1M: 1.25, cacheWritePer1M: 2.5 } },
  { pattern: /\bo3-mini\b|\bo4-mini\b/i, pricing: { inputPer1M: 1.1, outputPer1M: 4.4, cacheReadPer1M: 0.55, cacheWritePer1M: 1.1 } },
  { pattern: /\bo3\b/i, pricing: { inputPer1M: 2, outputPer1M: 8, cacheReadPer1M: 0.5, cacheWritePer1M: 2 } },
  // Gemini families
  { pattern: /gemini[-_.]?(?:2\.5|3|4)[-_.]?flash/i, pricing: { inputPer1M: 0.3, outputPer1M: 2.5, cacheReadPer1M: 0.075, cacheWritePer1M: 0.3 } },
  { pattern: /gemini[-_.]?(?:2\.5|3|4)[-_.]?(?:pro|neon)/i, pricing: { inputPer1M: 1.25, outputPer1M: 10, cacheReadPer1M: 0.3125, cacheWritePer1M: 1.25 } },
  // DeepSeek families
  { pattern: /deepseek[-_.]?(?:r1|reasoner)/i, pricing: { inputPer1M: 0.55, outputPer1M: 2.19, cacheReadPer1M: 0.14, cacheWritePer1M: 0.55 } },
  { pattern: /deepseek[-_.]?(?:v3|v4|chat)/i, pricing: { inputPer1M: 0.27, outputPer1M: 1.1, cacheReadPer1M: 0.07, cacheWritePer1M: 0.27 } },
]

/**
 * Resolve known reference list pricing for a model ID.
 * Returns `null` for explicitly free models (`-free`, `:free`) or unknown custom models.
 */
export function resolveModelPricing(modelId: string): ModelPricing | null {
  if (!modelId) return null
  if (/(?:-free|:free|\/free)\b/i.test(modelId)) return null
  for (const entry of KNOWN_MODEL_PRICING) {
    if (entry.pattern.test(modelId)) return entry.pricing
  }
  return null
}

function computeCacheHitPercent(cacheRead: number, effectiveInput: number): number | null {
  if (cacheRead <= 0 || effectiveInput <= 0) return null
  const pct = Math.min(100, (cacheRead / effectiveInput) * 100)
  return Math.round(pct * 10) / 10
}

/**
 * Pure aggregation function for workspace session token, cost, and cache telemetry.
 *
 * Key invariants:
 * 1. Both Claude and Pi backends include `cacheReadTokens` inside `inputTokens`.
 *    Therefore effective input denominator is `Math.max(input, cacheRead + cacheCreation)` —
 *    never `input + cacheRead`, which double-counted cache reads and halved the hit rate.
 * 2. Sessions with cumulative `billedInputTokens` / `billedCacheReadTokens` use those exact
 *    all-turn totals; legacy sessions gracefully fall back to snapshot `inputTokens` and set
 *    `isSnapshotOnly: true`.
 * 3. `totalTokens` is always consistently `effectiveInput + output`.
 * 4. `estimatedCacheSavingsUsd` is strictly `$0` for free or unknown unbilled models (never
 *    fabricating dollar savings on `$0.00` sessions).
 * 5. Daily 14-day trend prefers the real per-turn `dailyLedger` buckets when available.
 */
export function aggregateSessionsTelemetry(
  sessions: Session[],
  nowMs = Date.now(),
  days = 14,
  dailyLedger?: Record<string, DailyLedgerBucket>,
): WorkspaceTelemetrySummary {
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalCacheReadTokens = 0
  let totalCacheCreationTokens = 0
  let totalTokens = 0
  let totalCostUsd = 0
  let estimatedReferenceCostUsd = 0
  let estimatedCacheSavingsUsd = 0

  // Denominator only across sessions that have valid input/cache telemetry for accurate weighted hit rate
  let weightedCacheHitNumerator = 0
  let weightedCacheHitDenominator = 0

  let hasUnbilledSessions = false
  let hasSnapshotOnlySessions = false

  interface ModelAccum extends ModelTelemetryRow {
    cacheHitNumerator: number
    cacheHitDenominator: number
  }
  const modelMap = new Map<string, ModelAccum>()
  const fallbackDailyMap = new Map<string, DailyTelemetryPoint>()
  const sessionRows: SessionTelemetryRow[] = []

  // Seed continuous N-day buckets ending today
  const dateKeys: string[] = []
  for (let i = days - 1; i >= 0; i -= 1) {
    const dayTs = nowMs - i * 86_400_000
    const key = formatLedgerDate(dayTs)
    dateKeys.push(key)
    fallbackDailyMap.set(key, {
      date: key,
      sessions: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
    })
  }

  for (const s of sessions) {
    if (s.hidden) continue
    const u = s.tokenUsage
    const hasBilledCounters = typeof u?.billedInputTokens === 'number' && u.billedInputTokens > 0

    const rawInput = Math.max(0, hasBilledCounters ? u!.billedInputTokens! : (u?.inputTokens ?? 0))
    const cacheRead = Math.max(
      0,
      hasBilledCounters ? (u?.billedCacheReadTokens ?? 0) : (u?.cacheReadTokens ?? 0),
    )
    const cacheCreate = Math.max(
      0,
      hasBilledCounters ? (u?.billedCacheCreationTokens ?? 0) : (u?.cacheCreationTokens ?? 0),
    )
    const output = Math.max(0, u?.outputTokens ?? 0)

    // Effective total input guarantees denominator >= cacheRead + cacheCreate without double-counting
    const effectiveInput = Math.max(rawInput, cacheRead + cacheCreate)
    const uncachedInput = Math.max(0, effectiveInput - cacheRead - cacheCreate)
    const sessionTotal = effectiveInput + output
    const actualCost = Math.max(0, u?.costUsd ?? 0)
    const model = s.model || 'default'

    const isSnapshotOnly = !hasBilledCounters && sessionTotal > 0
    if (isSnapshotOnly) hasSnapshotOnlySessions = true
    if (sessionTotal > 0 && actualCost === 0) hasUnbilledSessions = true

    const pricing = resolveModelPricing(model)
    let sessionRefCost = 0
    let sessionCacheSavings = 0

    if (pricing) {
      if (actualCost === 0 && sessionTotal > 0) {
        sessionRefCost =
          (uncachedInput * pricing.inputPer1M +
            cacheRead * pricing.cacheReadPer1M +
            cacheCreate * pricing.cacheWritePer1M +
            output * pricing.outputPer1M) /
          1_000_000
      }
      // Only compute dollar savings if either actually billed OR matched to paid reference pricing
      if (cacheRead > 0 && (actualCost > 0 || sessionRefCost > 0)) {
        const savedPer1M = Math.max(0, pricing.inputPer1M - pricing.cacheReadPer1M)
        sessionCacheSavings = (cacheRead / 1_000_000) * savedPer1M
      }
    } else if (actualCost > 0 && cacheRead > 0 && effectiveInput > 0) {
      // Unknown paid model with real provider costUsd: infer conservative cache savings from actual bill
      const inferredEffectiveRate = actualCost / Math.max(1, uncachedInput + output * 3 + cacheRead * 0.1)
      sessionCacheSavings = cacheRead * inferredEffectiveRate * 0.9
    }

    totalInputTokens += effectiveInput
    totalOutputTokens += output
    totalCacheReadTokens += cacheRead
    totalCacheCreationTokens += cacheCreate
    totalTokens += sessionTotal
    totalCostUsd += actualCost
    estimatedReferenceCostUsd += sessionRefCost
    estimatedCacheSavingsUsd += sessionCacheSavings

    if (cacheRead > 0 && effectiveInput > 0) {
      weightedCacheHitNumerator += cacheRead
      weightedCacheHitDenominator += effectiveInput
    }

    // Model breakdown
    const mRow = modelMap.get(model) ?? {
      model,
      sessions: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 0,
      cacheHitPercent: null,
      costUsd: 0,
      estimatedReferenceCostUsd: 0,
      cacheHitNumerator: 0,
      cacheHitDenominator: 0,
    }
    mRow.sessions += 1
    mRow.inputTokens += effectiveInput
    mRow.outputTokens += output
    mRow.cacheReadTokens += cacheRead
    mRow.cacheCreationTokens += cacheCreate
    mRow.totalTokens += sessionTotal
    mRow.costUsd += actualCost
    mRow.estimatedReferenceCostUsd += sessionRefCost
    if (cacheRead > 0 && effectiveInput > 0) {
      mRow.cacheHitNumerator += cacheRead
      mRow.cacheHitDenominator += effectiveInput
    }
    modelMap.set(model, mRow)

    // Fallback daily trend bucket (used only for days without real ledger records)
    const ts = s.lastMessageAt || s.createdAt || nowMs
    const dayKey = formatLedgerDate(ts)
    const dRow = fallbackDailyMap.get(dayKey)
    if (dRow && sessionTotal > 0) {
      dRow.sessions += 1
      dRow.totalTokens += sessionTotal
      dRow.cacheReadTokens += cacheRead
      dRow.costUsd += actualCost
    }

    if (sessionTotal > 0 || actualCost > 0) {
      sessionRows.push({
        id: s.id,
        name: s.name || s.preview?.slice(0, 48) || 'Untitled Session',
        model,
        inputTokens: effectiveInput,
        outputTokens: output,
        cacheReadTokens: cacheRead,
        totalTokens: sessionTotal,
        cacheHitPercent: computeCacheHitPercent(cacheRead, effectiveInput),
        costUsd: actualCost,
        isSnapshotOnly,
        lastMessageAt: ts,
      })
    }
  }

  const cacheHitPercent = computeCacheHitPercent(
    weightedCacheHitNumerator,
    weightedCacheHitDenominator,
  )

  const byModel: ModelTelemetryRow[] = Array.from(modelMap.values())
    .map(({ cacheHitNumerator, cacheHitDenominator, ...rest }) => ({
      ...rest,
      cacheHitPercent: computeCacheHitPercent(cacheHitNumerator, cacheHitDenominator),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens)

  // Prefer real per-day incremental ledger buckets whenever present for a date
  const ledgerHasAny = Boolean(dailyLedger && Object.keys(dailyLedger).length > 0)
  const daily: DailyTelemetryPoint[] = dateKeys.map((dateKey) => {
    const ledgerEntry = dailyLedger?.[dateKey]
    if (ledgerEntry) {
      const effectiveLedgerInput = Math.max(
        ledgerEntry.inputTokens,
        ledgerEntry.cacheReadTokens + ledgerEntry.cacheCreationTokens,
      )
      return {
        date: dateKey,
        sessions: ledgerEntry.sessionIds.length,
        totalTokens: effectiveLedgerInput + ledgerEntry.outputTokens,
        cacheReadTokens: ledgerEntry.cacheReadTokens,
        costUsd: ledgerEntry.costUsd,
      }
    }
    return fallbackDailyMap.get(dateKey)!
  })

  const topSessions = sessionRows
    .sort((a, b) => (b.costUsd !== a.costUsd ? b.costUsd - a.costUsd : b.totalTokens - a.totalTokens))
    .slice(0, 10)

  return {
    sessionCount: sessions.filter((s) => !s.hidden).length,
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalCacheCreationTokens,
    totalTokens,
    totalCostUsd,
    estimatedReferenceCostUsd,
    hasUnbilledSessions,
    hasSnapshotOnlySessions,
    usesDailyLedger: ledgerHasAny,
    cacheHitPercent,
    estimatedCacheSavingsUsd,
    byModel,
    daily,
    topSessions,
  }
}

export function registerTelemetryHandlers(server: RpcServer, deps: HandlerDeps): void {
  server.handle(
    RPC_CHANNELS.telemetry.GET_SUMMARY,
    async (_ctx, workspaceId?: string): Promise<WorkspaceTelemetrySummary> => {
      await deps.sessionManager.waitForSessionsLoaded()
      const sessions = deps.sessionManager.getSessions(workspaceId)
      let dailyLedger: Record<string, DailyLedgerBucket> | undefined
      if (workspaceId) {
        const ws = getWorkspaceByNameOrId(workspaceId)
        if (ws) {
          dailyLedger = await loadDailyUsageLedger(ws.rootPath)
        }
      }
      return aggregateSessionsTelemetry(sessions, Date.now(), 14, dailyLedger)
    },
  )
}
