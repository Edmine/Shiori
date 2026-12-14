/**
 * Protocol types for Shiori's Usage, Cost & Prompt Cache Telemetry Dashboard.
 */

export interface ModelTelemetryRow {
  model: string
  sessions: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  totalTokens: number
  /** Weighted cache hit percentage for this model (0..100, or null when no cache telemetry) */
  cacheHitPercent: number | null
  /** Provider-reported billed cost in USD */
  costUsd: number
  /** Reference cost in USD using known official list pricing (for unbilled relays/quotas) */
  estimatedReferenceCostUsd: number
}

export interface DailyTelemetryPoint {
  /** YYYY-MM-DD in local time */
  date: string
  sessions: number
  totalTokens: number
  cacheReadTokens: number
  costUsd: number
}

export interface SessionTelemetryRow {
  id: string
  name: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  totalTokens: number
  cacheHitPercent: number | null
  costUsd: number
  /** True for legacy sessions recorded before cumulative billedInputTokens tracking existed */
  isSnapshotOnly: boolean
  lastMessageAt: number
}

export interface WorkspaceTelemetrySummary {
  sessionCount: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadTokens: number
  totalCacheCreationTokens: number
  totalTokens: number
  /** Actual provider-reported USD spend (0 for unbilled custom relays / free quotas) */
  totalCostUsd: number
  /** Reference USD equivalent for sessions where provider did not report costUsd (0 when unknown/free) */
  estimatedReferenceCostUsd: number
  /** True when at least one active session had tokens without provider-reported costUsd */
  hasUnbilledSessions: boolean
  /** True when at least one session only has legacy last-turn snapshot input counts */
  hasSnapshotOnlySessions: boolean
  /** True when daily chart is backed by the real per-turn daily ledger */
  usesDailyLedger: boolean
  /** Accurate weighted cache hit percentage (cacheRead / effectiveInput, 0..100, or null) */
  cacheHitPercent: number | null
  /** Estimated USD saved via prompt cache reads (strictly 0 for free/unpriced models) */
  estimatedCacheSavingsUsd: number
  byModel: ModelTelemetryRow[]
  daily: DailyTelemetryPoint[]
  topSessions: SessionTelemetryRow[]
}

export interface CreateAutomationHookInput {
  eventName: string
  name: string
  matcher?: string
  cron?: string
  enabled?: boolean
  actionType: 'prompt' | 'webhook' | 'script'
  prompt?: string
  webhookUrl?: string
  scriptPath?: string
}

export interface CreateAutomationHookResult {
  ok: boolean
  id?: string
  error?: string
}
