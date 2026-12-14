import type { AgentEventUsage } from '@craft-agent/core/types'

/** The cumulative counters of a session's token usage that a turn adds to. */
export interface CumulativeUsage {
  outputTokens: number
  costUsd: number
  billedInputTokens?: number
  billedCacheReadTokens?: number
  billedCacheCreationTokens?: number
  lastRunningTotals?: {
    costUsd: number
    outputTokens: number
    inputTokens?: number
    cacheReadTokens?: number
    cacheCreationTokens?: number
  }
}

/** Exact per-turn increment produced by `addTurnUsage` (used to record daily usage ledger). */
export interface TurnUsageDelta {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  costUsd: number
}

/**
 * Add one turn's output tokens, billed input/cache tokens, and cost to a session's cumulative usage.
 * Returns the exact delta added in this turn so callers can record accurate per-day ledger entries.
 *
 * Backends that report running totals (Claude's `total_cost_usd`/`modelUsage` keep growing across
 * turns and resumes) add only the change since the totals counted last: summing them counted every
 * earlier turn again on each new one. Totals below the last ones mean the backend started counting
 * again (/clear, a new SDK session) and count in full; all-zero totals (crash/startup results) carry
 * nothing and are skipped.
 */
export function addTurnUsage(target: CumulativeUsage, usage: AgentEventUsage): TurnUsageDelta {
  const totals = usage.runningTotals
  if (!totals) {
    const inputDelta = Math.max(
      0,
      usage.billedInputTokens ??
        Math.max(usage.inputTokens, (usage.cacheReadTokens ?? 0) + (usage.cacheCreationTokens ?? 0)),
    )
    const cacheReadDelta = Math.max(0, usage.billedCacheReadTokens ?? usage.cacheReadTokens ?? 0)
    const cacheCreationDelta = Math.max(0, usage.billedCacheCreationTokens ?? usage.cacheCreationTokens ?? 0)
    const outputDelta = Math.max(0, usage.outputTokens)
    const costDelta = Math.max(0, usage.costUsd ?? 0)

    target.outputTokens += outputDelta
    target.costUsd += costDelta
    if (inputDelta > 0) target.billedInputTokens = (target.billedInputTokens ?? 0) + inputDelta
    if (cacheReadDelta > 0) target.billedCacheReadTokens = (target.billedCacheReadTokens ?? 0) + cacheReadDelta
    if (cacheCreationDelta > 0) {
      target.billedCacheCreationTokens = (target.billedCacheCreationTokens ?? 0) + cacheCreationDelta
    }
    return {
      inputTokens: inputDelta,
      outputTokens: outputDelta,
      cacheReadTokens: cacheReadDelta,
      cacheCreationTokens: cacheCreationDelta,
      costUsd: costDelta,
    }
  }

  if (totals.costUsd <= 0 && totals.outputTokens <= 0 && (totals.inputTokens ?? 0) <= 0) {
    return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 }
  }

  const last = target.lastRunningTotals
  const monotonic =
    last &&
    totals.costUsd >= last.costUsd &&
    totals.outputTokens >= last.outputTokens &&
    (totals.inputTokens === undefined || totals.inputTokens >= (last.inputTokens ?? 0))

  const baseCost = monotonic ? last.costUsd : 0
  const baseOut = monotonic ? last.outputTokens : 0
  const baseIn = monotonic ? (last.inputTokens ?? 0) : 0
  const baseCacheRead = monotonic ? (last.cacheReadTokens ?? 0) : 0
  const baseCacheCreate = monotonic ? (last.cacheCreationTokens ?? 0) : 0

  const outputDelta = Math.max(0, totals.outputTokens - baseOut)
  const costDelta = Math.max(0, totals.costUsd - baseCost)
  const inputDelta =
    totals.inputTokens !== undefined
      ? Math.max(0, totals.inputTokens - baseIn)
      : Math.max(0, usage.inputTokens)
  const cacheReadDelta =
    totals.cacheReadTokens !== undefined
      ? Math.max(0, totals.cacheReadTokens - baseCacheRead)
      : Math.max(0, usage.cacheReadTokens ?? 0)
  const cacheCreationDelta =
    totals.cacheCreationTokens !== undefined
      ? Math.max(0, totals.cacheCreationTokens - baseCacheCreate)
      : Math.max(0, usage.cacheCreationTokens ?? 0)

  target.outputTokens += outputDelta
  target.costUsd += costDelta
  if (inputDelta > 0) target.billedInputTokens = (target.billedInputTokens ?? 0) + inputDelta
  if (cacheReadDelta > 0) target.billedCacheReadTokens = (target.billedCacheReadTokens ?? 0) + cacheReadDelta
  if (cacheCreationDelta > 0) {
    target.billedCacheCreationTokens = (target.billedCacheCreationTokens ?? 0) + cacheCreationDelta
  }
  target.lastRunningTotals = { ...totals }

  return {
    inputTokens: inputDelta,
    outputTokens: outputDelta,
    cacheReadTokens: cacheReadDelta,
    cacheCreationTokens: cacheCreationDelta,
    costUsd: costDelta,
  }
}

/** What a branch's starting totals are read from: the session it was branched from. */
export interface BranchParent {
  sdkSessionId?: string
  tokenUsage?: Pick<CumulativeUsage, 'lastRunningTotals'>
}

/**
 * The running totals a branch starts from once its fork of the parent's SDK session is established.
 */
export function branchStartTotals(
  parent: BranchParent | null | undefined,
  forkedSdkSessionId: string,
): CumulativeUsage['lastRunningTotals'] {
  const totals = parent?.sdkSessionId === forkedSdkSessionId ? parent.tokenUsage?.lastRunningTotals : undefined
  return totals ? { ...totals } : undefined
}
