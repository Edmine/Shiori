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
  costUsd: number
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
  costUsd: number
  lastMessageAt: number
}

export interface WorkspaceTelemetrySummary {
  sessionCount: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadTokens: number
  totalCacheCreationTokens: number
  totalTokens: number
  totalCostUsd: number
  /** Weighted cache hit percentage across sessions with cache telemetry (0..100, or null) */
  cacheHitPercent: number | null
  /** Conservative estimated USD saved via prompt cache reads */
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
