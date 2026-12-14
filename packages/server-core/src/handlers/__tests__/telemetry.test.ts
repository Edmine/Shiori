import { describe, expect, it } from 'bun:test'
import type { Session } from '@craft-agent/shared/protocol'
import { aggregateSessionsTelemetry, resolveModelPricing } from '../rpc/telemetry'

function makeSession(overrides: Partial<Session>): Session {
  return {
    id: 's1',
    workspaceId: 'ws-1',
    workspaceName: 'Test',
    lastMessageAt: Date.now(),
    messages: [],
    isProcessing: false,
    ...overrides,
  }
}

describe('aggregateSessionsTelemetry', () => {
  it('computes accurate cache hit rate without double-counting cacheReadTokens inside inputTokens', () => {
    const now = new Date('2026-12-14T12:00:00Z').getTime()
    // Matches real Claude/Pi adapter payload where inputTokens ALREADY includes cacheReadTokens
    const sessions: Session[] = [
      makeSession({
        id: 's-real',
        name: 'Real Shiori Session',
        model: 'claude-opus-4-6',
        lastMessageAt: now,
        tokenUsage: {
          inputTokens: 339_723,
          outputTokens: 225_957,
          totalTokens: 549_131, // intentionally stale vs input+output
          contextTokens: 0,
          costUsd: 4.5,
          cacheReadTokens: 320_874,
          cacheCreationTokens: 0,
          billedInputTokens: 1_000_000,
          billedCacheReadTokens: 900_000,
          billedCacheCreationTokens: 20_000,
        },
      }),
    ]

    const summary = aggregateSessionsTelemetry(sessions, now, 7)
    // Uses cumulative billedInputTokens (1,000,000) rather than last-turn snapshot (339,723)
    expect(summary.totalInputTokens).toBe(1_000_000)
    expect(summary.totalOutputTokens).toBe(225_957)
    expect(summary.totalTokens).toBe(1_225_957) // always effectiveInput + output
    expect(summary.totalCacheReadTokens).toBe(900_000)
    // Accurate 90.0%, NOT double-counted 900k / (1M + 900k) = 47.4%!
    expect(summary.cacheHitPercent).toBe(90)
    // Claude Opus savings: 0.9M * ($15 - $1.5) = $12.15
    expect(summary.estimatedCacheSavingsUsd).toBeCloseTo(12.15, 2)
    expect(summary.hasSnapshotOnlySessions).toBe(false)
    expect(summary.byModel[0]!.cacheHitPercent).toBe(90)
  })

  it('never fabricates dollar savings for free or unknown unbilled models', () => {
    const now = new Date('2026-12-14T12:00:00Z').getTime()
    const sessions: Session[] = [
      makeSession({
        id: 's-free',
        name: 'Free Flash',
        model: 'opencode-zen-free/deepseek-v4.1-flash-free',
        lastMessageAt: now,
        tokenUsage: {
          inputTokens: 100_000,
          outputTokens: 10_000,
          totalTokens: 110_000,
          contextTokens: 0,
          costUsd: 0,
          cacheReadTokens: 80_000,
        },
      }),
      makeSession({
        id: 's-hidden',
        hidden: true,
        tokenUsage: {
          inputTokens: 999_999,
          outputTokens: 1,
          totalTokens: 1_000_000,
          contextTokens: 0,
          costUsd: 99,
        },
      }),
    ]

    expect(resolveModelPricing('opencode-zen-free/deepseek-v4.1-flash-free')).toBeNull()
    const summary = aggregateSessionsTelemetry(sessions, now, 7)
    expect(summary.sessionCount).toBe(1)
    expect(summary.totalCostUsd).toBe(0)
    expect(summary.estimatedReferenceCostUsd).toBe(0)
    expect(summary.estimatedCacheSavingsUsd).toBe(0)
    expect(summary.cacheHitPercent).toBe(80)
    expect(summary.hasUnbilledSessions).toBe(true)
    expect(summary.hasSnapshotOnlySessions).toBe(true)
  })

  it('prefers real per-day incremental ledger over session lastMessageAt fallback', () => {
    const now = new Date('2026-12-14T12:00:00Z').getTime()
    const yesterday = new Date(now - 86_400_000)
    const yKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
    const today = new Date(now)
    const tKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

    const sessions: Session[] = [
      makeSession({
        id: 's-multi-day',
        model: 'gpt-5.4',
        lastMessageAt: now,
        tokenUsage: {
          inputTokens: 50_000,
          outputTokens: 10_000,
          totalTokens: 60_000,
          contextTokens: 0,
          costUsd: 0.5,
          billedInputTokens: 300_000,
          billedCacheReadTokens: 200_000,
        },
      }),
    ]

    const summary = aggregateSessionsTelemetry(sessions, now, 3, {
      [yKey]: {
        date: yKey,
        inputTokens: 250_000,
        outputTokens: 8_000,
        cacheReadTokens: 160_000,
        cacheCreationTokens: 0,
        costUsd: 0.4,
        sessionIds: ['s-multi-day'],
      },
      [tKey]: {
        date: tKey,
        inputTokens: 50_000,
        outputTokens: 2_000,
        cacheReadTokens: 40_000,
        cacheCreationTokens: 0,
        costUsd: 0.1,
        sessionIds: ['s-multi-day'],
      },
    })

    expect(summary.usesDailyLedger).toBe(true)
    const yPoint = summary.daily.find((d) => d.date === yKey)
    const tPoint = summary.daily.find((d) => d.date === tKey)
    expect(yPoint?.totalTokens).toBe(258_000)
    expect(tPoint?.totalTokens).toBe(52_000)
  })
})
