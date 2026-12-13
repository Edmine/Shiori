import {
  RPC_CHANNELS,
  type DailyTelemetryPoint,
  type ModelTelemetryRow,
  type Session,
  type SessionTelemetryRow,
  type WorkspaceTelemetrySummary,
} from '@craft-agent/shared/protocol'
import type { RpcServer } from '@craft-agent/server-core/transport'
import type { HandlerDeps } from '../handler-deps'

export const HANDLED_CHANNELS = [RPC_CHANNELS.telemetry.GET_SUMMARY] as const

function formatLocalDate(ts: number): string {
  const d = new Date(ts)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/**
 * Pure aggregation function for workspace session token, cost, and cache telemetry.
 */
export function aggregateSessionsTelemetry(
  sessions: Session[],
  nowMs = Date.now(),
  days = 14,
): WorkspaceTelemetrySummary {
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalCacheReadTokens = 0
  let totalCacheCreationTokens = 0
  let totalTokens = 0
  let totalCostUsd = 0

  const modelMap = new Map<string, ModelTelemetryRow>()
  const dailyMap = new Map<string, DailyTelemetryPoint>()
  const sessionRows: SessionTelemetryRow[] = []

  // Seed continuous N-day buckets ending today
  for (let i = days - 1; i >= 0; i -= 1) {
    const dayTs = nowMs - i * 86_400_000
    const key = formatLocalDate(dayTs)
    dailyMap.set(key, {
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
    const input = Math.max(0, u?.inputTokens ?? 0)
    const output = Math.max(0, u?.outputTokens ?? 0)
    const cacheRead = Math.max(0, u?.cacheReadTokens ?? 0)
    const cacheCreate = Math.max(0, u?.cacheCreationTokens ?? 0)
    const total = Math.max(0, u?.totalTokens ?? input + output + cacheRead + cacheCreate)
    const cost = Math.max(0, u?.costUsd ?? 0)
    const model = s.model || 'default'

    totalInputTokens += input
    totalOutputTokens += output
    totalCacheReadTokens += cacheRead
    totalCacheCreationTokens += cacheCreate
    totalTokens += total
    totalCostUsd += cost

    // Model breakdown
    const mRow = modelMap.get(model) ?? {
      model,
      sessions: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 0,
      costUsd: 0,
    }
    mRow.sessions += 1
    mRow.inputTokens += input
    mRow.outputTokens += output
    mRow.cacheReadTokens += cacheRead
    mRow.cacheCreationTokens += cacheCreate
    mRow.totalTokens += total
    mRow.costUsd += cost
    modelMap.set(model, mRow)

    // Daily trend bucket
    const ts = s.lastMessageAt || s.createdAt || nowMs
    const dayKey = formatLocalDate(ts)
    const dRow = dailyMap.get(dayKey)
    if (dRow) {
      dRow.sessions += 1
      dRow.totalTokens += total
      dRow.cacheReadTokens += cacheRead
      dRow.costUsd += cost
    }

    if (total > 0 || cost > 0) {
      sessionRows.push({
        id: s.id,
        name: s.name || s.preview?.slice(0, 48) || 'Untitled Session',
        model,
        inputTokens: input,
        outputTokens: output,
        cacheReadTokens: cacheRead,
        totalTokens: total,
        costUsd: cost,
        lastMessageAt: ts,
      })
    }
  }

  const cacheDenominator = totalInputTokens + totalCacheReadTokens + totalCacheCreationTokens
  const cacheHitPercent =
    cacheDenominator > 0 && totalCacheReadTokens > 0
      ? Math.round((totalCacheReadTokens / cacheDenominator) * 1000) / 10
      : null

  // Conservative estimate: cached reads typically save ~90% of input token cost (~$2.70 per 1M tokens baseline)
  const estimatedCacheSavingsUsd = (totalCacheReadTokens / 1_000_000) * 2.7

  const byModel = Array.from(modelMap.values()).sort((a, b) => b.totalTokens - a.totalTokens)
  const daily = Array.from(dailyMap.values())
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
      return aggregateSessionsTelemetry(sessions)
    },
  )
}
