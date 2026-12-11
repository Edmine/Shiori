import type { ContextUsageSnapshot } from '@craft-agent/core/types'
import { formatTokenCount } from './model-picker-helpers'

export interface ContextStatus {
  isCompacting?: boolean
  /** Legacy input count; an estimate of occupancy, not a compaction policy. */
  inputTokens?: number
  /** Real provider-reported cached input tokens read in this session. */
  cacheReadTokens?: number
  /** Real provider-reported cache write tokens in this session. */
  cacheCreationTokens?: number
  contextWindow?: number
  contextUsage?: ContextUsageSnapshot
}

const validCount = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const validLimit = (value: number | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

/** Snapshot presence is authoritative even when its count/limit is unknown.
 * Never resurrect a pre-compaction legacy count or fabricate a policy threshold. */
export function getContextDisplay(status?: ContextStatus, modelContextWindow?: number | null) {
  const snapshot = status?.contextUsage
  const usedTokens = validCount(snapshot ? snapshot.usedTokens : status?.inputTokens)
  const limitTokens = snapshot
    ? validLimit(snapshot.limitTokens)
    : validLimit(status?.contextWindow) ?? validLimit(modelContextWindow ?? undefined)
  const isStale = snapshot?.isStale ?? false
  const percent = usedTokens !== null && limitTokens !== null
    ? Math.round(usedTokens / limitTokens * 100)
    : null
  const totalInputTokens = validCount(status?.inputTokens)
  const cacheReadTokens = validCount(status?.cacheReadTokens)
  const cacheHitPercent = totalInputTokens !== null && totalInputTokens > 0 && cacheReadTokens !== null && cacheReadTokens > 0
    ? Math.min(100, Math.round((cacheReadTokens / totalInputTokens) * 100))
    : null
  return {
    visible: !!snapshot || usedTokens !== null,
    usedTokens,
    limitTokens,
    limitKind: snapshot?.limitKind ?? 'context',
    percent,
    isEstimate: snapshot?.isEstimate ?? true,
    isStale,
    canCompact: snapshot?.canCompact === true,
    showWarning: percent !== null && percent >= 80 && !isStale && !status?.isCompacting,
    optimization: snapshot?.optimization,
    cacheReadTokens,
    cacheHitPercent,
  }
}

type Translate = (key: string, options?: Record<string, string | number>) => string

/** Shared text contract keeps desktop and compact/mobile labels identical. */
export function getContextDisplayLabels(display: ReturnType<typeof getContextDisplay>, t: Translate) {
  const opt = display.optimization
  return {
    window: t(display.limitKind === 'compaction' ? 'chat.contextUsage.compactionWindow' : 'chat.contextUsage.contextWindow'),
    usage: display.usedTokens === null
      ? t('chat.contextUsage.unknown')
      : display.limitTokens !== null
        ? t('chat.contextUsage.tokensOfLimit', { used: formatTokenCount(display.usedTokens), limit: formatTokenCount(display.limitTokens) })
        : t('chat.tokensUsed', { displayCount: formatTokenCount(display.usedTokens) }),
    percent: display.percent !== null ? t('chat.contextUsage.percentUsed', { percent: display.percent }) : '',
    qualifier: [display.isEstimate && t('chat.contextUsage.estimated'), display.isStale && t('chat.contextUsage.stale')].filter(Boolean).join(' · '),
    cacheHit: display.cacheHitPercent !== null && display.cacheReadTokens !== null
      ? t('chat.contextUsage.cacheHit', { percent: display.cacheHitPercent, saved: formatTokenCount(display.cacheReadTokens) })
      : '',
    optimizationSaved: opt && opt.savedTokens > 0
      ? t('chat.contextUsage.smartSaved', { saved: formatTokenCount(opt.savedTokens), count: opt.foldedItems })
      : '',
    shadowReady: opt?.shadowReady ? t('chat.contextUsage.shadowReady') : '',
  }
}
