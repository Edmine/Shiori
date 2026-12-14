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
  scanPiSessionUsage,
  type DailyLedgerBucket,
  type PiSessionScannedUsage,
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

function computePricingEstimates(
  model: string,
  uncachedInput: number,
  cacheRead: number,
  cacheCreate: number,
  output: number,
  actualCost: number,
): { refCostUsd: number; cacheSavingsUsd: number } {
  const pricing = resolveModelPricing(model)
  const total = uncachedInput + cacheRead + cacheCreate + output
  let refCostUsd = 0
  let cacheSavingsUsd = 0

  if (pricing) {
    if (actualCost === 0 && total > 0) {
      refCostUsd =
        (uncachedInput * pricing.inputPer1M +
          cacheRead * pricing.cacheReadPer1M +
          cacheCreate * pricing.cacheWritePer1M +
          output * pricing.outputPer1M) /
        1_000_000
    }
    if (cacheRead > 0 && (actualCost > 0 || refCostUsd > 0)) {
      const savedPer1M = Math.max(0, pricing.inputPer1M - pricing.cacheReadPer1M)
      cacheSavingsUsd = (cacheRead / 1_000_000) * savedPer1M
    }
  } else if (actualCost > 0 && cacheRead > 0) {
    const inferredEffectiveRate = actualCost / Math.max(1, uncachedInput + output * 3 + cacheRead * 0.1)
    cacheSavingsUsd = cacheRead * inferredEffectiveRate * 0.9
  }

  return { refCostUsd, cacheSavingsUsd }
}

/**
 * Pure aggregation function for workspace session token, cost, and cache telemetry.
 *
 * When `piScannedBySessionId` provides exact per-API-call records scanned from
 * `<session>/.pi-sessions/*.jsonl`, those exact multi-step, multi-day, per-model
 * totals take precedence over `session.jsonl` header snapshots.
 */
export function aggregateSessionsTelemetry(
  sessions: Session[],
  nowMs = Date.now(),
  days = 14,
  dailyLedger?: Record<string, DailyLedgerBucket>,
  piScannedBySessionId?: Map<string, PiSessionScannedUsage>,
): WorkspaceTelemetrySummary {
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalCacheReadTokens = 0
  let totalCacheCreationTokens = 0
  let totalTokens = 0
  let totalCostUsd = 0
  let estimatedReferenceCostUsd = 0
  let estimatedCacheSavingsUsd = 0

  let weightedCacheHitNumerator = 0
  let weightedCacheHitDenominator = 0

  let hasUnbilledSessions = false
  let hasSnapshotOnlySessions = false
  let hasExactDailyRecords = false

  interface ModelAccum extends ModelTelemetryRow {
    cacheHitNumerator: number
    cacheHitDenominator: number
    sessionIdSet: Set<string>
  }
  const modelMap = new Map<string, ModelAccum>()

  interface DailyAccum {
    date: string
    sessionIdSet: Set<string>
    totalTokens: number
    cacheReadTokens: number
    costUsd: number
  }
  const piDailyMap = new Map<string, DailyAccum>()
  const fallbackDailyMap = new Map<string, DailyAccum>()
  const sessionRows: SessionTelemetryRow[] = []

  const dateKeys: string[] = []
  for (let i = days - 1; i >= 0; i -= 1) {
    const dayTs = nowMs - i * 86_400_000
    const key = formatLedgerDate(dayTs)
    dateKeys.push(key)
    piDailyMap.set(key, { date: key, sessionIdSet: new Set(), totalTokens: 0, cacheReadTokens: 0, costUsd: 0 })
    fallbackDailyMap.set(key, { date: key, sessionIdSet: new Set(), totalTokens: 0, cacheReadTokens: 0, costUsd: 0 })
  }

  const addToModel = (
    model: string,
    sessionId: string,
    effectiveInput: number,
    output: number,
    cacheRead: number,
    cacheCreate: number,
    actualCost: number,
    refCost: number,
  ) => {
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
      sessionIdSet: new Set<string>(),
    }
    mRow.sessionIdSet.add(sessionId)
    mRow.sessions = mRow.sessionIdSet.size
    mRow.inputTokens += effectiveInput
    mRow.outputTokens += output
    mRow.cacheReadTokens += cacheRead
    mRow.cacheCreationTokens += cacheCreate
    mRow.totalTokens += effectiveInput + output
    mRow.costUsd += actualCost
    mRow.estimatedReferenceCostUsd += refCost
    if (cacheRead > 0 && effectiveInput > 0) {
      mRow.cacheHitNumerator += cacheRead
      mRow.cacheHitDenominator += effectiveInput
    }
    modelMap.set(model, mRow)
  }

  const piScannedSessionIds = new Set<string>()

  for (const s of sessions) {
    if (s.hidden) continue
    const piScanned = piScannedBySessionId?.get(s.id)

    if (piScanned && piScanned.callCount > 0) {
      piScannedSessionIds.add(s.id)
      hasExactDailyRecords = true

      const effectiveInput = piScanned.effectiveInputTokens
      const output = piScanned.outputTokens
      const cacheRead = piScanned.cacheReadTokens
      const cacheCreate = piScanned.cacheCreationTokens
      const sessionTotal = effectiveInput + output
      const actualCost = Math.max(piScanned.costUsd, s.tokenUsage?.costUsd ?? 0)

      if (sessionTotal > 0 && actualCost === 0) hasUnbilledSessions = true

      totalInputTokens += effectiveInput
      totalOutputTokens += output
      totalCacheReadTokens += cacheRead
      totalCacheCreationTokens += cacheCreate
      totalTokens += sessionTotal
      totalCostUsd += actualCost

      if (cacheRead > 0 && effectiveInput > 0) {
        weightedCacheHitNumerator += cacheRead
        weightedCacheHitDenominator += effectiveInput
      }

      // Attribute each API call accurately to its own model and calendar date
      for (const rec of piScanned.records) {
        const { refCostUsd, cacheSavingsUsd } = computePricingEstimates(
          rec.model,
          rec.uncachedInput,
          rec.cacheRead,
          rec.cacheWrite,
          rec.output,
          rec.costUsd,
        )
        estimatedReferenceCostUsd += refCostUsd
        estimatedCacheSavingsUsd += cacheSavingsUsd

        addToModel(
          rec.model,
          s.id,
          rec.effectiveInput,
          rec.output,
          rec.cacheRead,
          rec.cacheWrite,
          rec.costUsd,
          refCostUsd,
        )

        const dBucket = piDailyMap.get(rec.date)
        if (dBucket) {
          dBucket.sessionIdSet.add(s.id)
          dBucket.totalTokens += rec.effectiveInput + rec.output
          dBucket.cacheReadTokens += rec.cacheRead
          dBucket.costUsd += rec.costUsd
        }
      }

      sessionRows.push({
        id: s.id,
        name: s.name || s.preview?.slice(0, 48) || 'Untitled Session',
        model: s.model || piScanned.records[piScanned.records.length - 1]?.model || 'default',
        inputTokens: effectiveInput,
        outputTokens: output,
        cacheReadTokens: cacheRead,
        totalTokens: sessionTotal,
        cacheHitPercent: computeCacheHitPercent(cacheRead, effectiveInput),
        costUsd: actualCost,
        isSnapshotOnly: false,
        lastMessageAt: s.lastMessageAt || s.createdAt || nowMs,
      })
      continue
    }

    // Non-Pi session (e.g. Claude SDK or empty session): use billed* counters or snapshot fallback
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

    const effectiveInput = Math.max(rawInput, cacheRead + cacheCreate)
    const uncachedInput = Math.max(0, effectiveInput - cacheRead - cacheCreate)
    const sessionTotal = effectiveInput + output
    const actualCost = Math.max(0, u?.costUsd ?? 0)
    const model = s.model || 'default'

    const isSnapshotOnly = !hasBilledCounters && sessionTotal > 0
    if (isSnapshotOnly) hasSnapshotOnlySessions = true
    if (sessionTotal > 0 && actualCost === 0) hasUnbilledSessions = true

    const { refCostUsd, cacheSavingsUsd } = computePricingEstimates(
      model,
      uncachedInput,
      cacheRead,
      cacheCreate,
      output,
      actualCost,
    )

    totalInputTokens += effectiveInput
    totalOutputTokens += output
    totalCacheReadTokens += cacheRead
    totalCacheCreationTokens += cacheCreate
    totalTokens += sessionTotal
    totalCostUsd += actualCost
    estimatedReferenceCostUsd += refCostUsd
    estimatedCacheSavingsUsd += cacheSavingsUsd

    if (cacheRead > 0 && effectiveInput > 0) {
      weightedCacheHitNumerator += cacheRead
      weightedCacheHitDenominator += effectiveInput
    }

    addToModel(model, s.id, effectiveInput, output, cacheRead, cacheCreate, actualCost, refCostUsd)

    const ts = s.lastMessageAt || s.createdAt || nowMs
    const dayKey = formatLedgerDate(ts)
    const dRow = fallbackDailyMap.get(dayKey)
    if (dRow && sessionTotal > 0) {
      dRow.sessionIdSet.add(s.id)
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
    .map(({ cacheHitNumerator, cacheHitDenominator, sessionIdSet: _set, ...rest }) => ({
      ...rest,
      cacheHitPercent: computeCacheHitPercent(cacheHitNumerator, cacheHitDenominator),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens)

  // Combine exact Pi daily records with non-Pi daily ledger / fallback without double-counting
  const ledgerHasAny = Boolean(dailyLedger && Object.keys(dailyLedger).length > 0)
  const daily: DailyTelemetryPoint[] = dateKeys.map((dateKey) => {
    const piDay = piDailyMap.get(dateKey)!
    const ledgerEntry = dailyLedger?.[dateKey]
    const fallbackDay = fallbackDailyMap.get(dateKey)!

    let extraTokens = 0
    let extraCacheRead = 0
    let extraCost = 0
    const mergedSessions = new Set<string>(piDay.sessionIdSet)

    // Only pull ledgerEntry if it contains sessions NOT already counted via exact Pi transcript scan
    if (ledgerEntry) {
      const hasNonPiInLedger = ledgerEntry.sessionIds.some((id) => !piScannedSessionIds.has(id))
      if (hasNonPiInLedger && piDay.totalTokens === 0) {
        const effIn = Math.max(ledgerEntry.inputTokens, ledgerEntry.cacheReadTokens + ledgerEntry.cacheCreationTokens)
        extraTokens = effIn + ledgerEntry.outputTokens
        extraCacheRead = ledgerEntry.cacheReadTokens
        extraCost = ledgerEntry.costUsd
        for (const id of ledgerEntry.sessionIds) mergedSessions.add(id)
      }
    } else if (fallbackDay.totalTokens > 0) {
      extraTokens = fallbackDay.totalTokens
      extraCacheRead = fallbackDay.cacheReadTokens
      extraCost = fallbackDay.costUsd
      for (const id of fallbackDay.sessionIdSet) mergedSessions.add(id)
    }

    return {
      date: dateKey,
      sessions: mergedSessions.size,
      totalTokens: piDay.totalTokens + extraTokens,
      cacheReadTokens: piDay.cacheReadTokens + extraCacheRead,
      costUsd: piDay.costUsd + extraCost,
    }
  })

  const topSessions = sessionRows
    .sort((a, b) => (b.totalTokens !== a.totalTokens ? b.totalTokens - a.totalTokens : b.costUsd - a.costUsd))
    .slice(0, 12)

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
    usesDailyLedger: hasExactDailyRecords || ledgerHasAny,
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

      // Scan exact per-API-call Pi transcripts (.pi-sessions/*.jsonl) with mtime caching
      const piScannedBySessionId = new Map<string, PiSessionScannedUsage>()
      for (const s of sessions) {
        if (s.hidden) continue
        const sessionPath = deps.sessionManager.getSessionPath(s.id)
        if (!sessionPath) continue
        const scanned = scanPiSessionUsage(sessionPath, s.model || 'default', s.lastMessageAt || s.createdAt)
        if (scanned) {
          piScannedBySessionId.set(s.id, scanned)
        }
      }

      return aggregateSessionsTelemetry(sessions, Date.now(), 14, dailyLedger, piScannedBySessionId)
    },
  )
}
