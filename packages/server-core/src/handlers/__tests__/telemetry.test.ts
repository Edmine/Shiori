import { describe, expect, it } from 'bun:test'
import type { Session } from '@craft-agent/shared/protocol'
import { aggregateSessionsTelemetry } from '../rpc/telemetry'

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
  it('computes totals, cache hit rate, model breakdown, and daily buckets accurately', () => {
    const now = new Date('2026-12-13T12:00:00Z').getTime()
    const sessions: Session[] = [
      makeSession({
        id: 's-1',
        name: 'Refactor Auth',
        model: 'claude-opus-4-6',
        lastMessageAt: now,
        tokenUsage: {
          inputTokens: 20_000,
          outputTokens: 5_000,
          totalTokens: 125_000,
          contextTokens: 25_000,
          costUsd: 1.25,
          cacheReadTokens: 100_000,
          cacheCreationTokens: 0,
        },
      }),
      makeSession({
        id: 's-2',
        name: 'Quick Fix',
        model: 'gpt-5.4',
        lastMessageAt: now - 86_400_000,
        tokenUsage: {
          inputTokens: 10_000,
          outputTokens: 2_000,
          totalTokens: 12_000,
          contextTokens: 12_000,
          costUsd: 0.15,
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

    const summary = aggregateSessionsTelemetry(sessions, now, 7)
    expect(summary.sessionCount).toBe(2)
    expect(summary.totalInputTokens).toBe(30_000)
    expect(summary.totalOutputTokens).toBe(7_000)
    expect(summary.totalCacheReadTokens).toBe(100_000)
    expect(summary.totalTokens).toBe(137_000)
    expect(summary.totalCostUsd).toBeCloseTo(1.4, 5)
    // 100k / (30k + 100k) = 76.9%
    expect(summary.cacheHitPercent).toBeCloseTo(76.9, 1)
    expect(summary.estimatedCacheSavingsUsd).toBeCloseTo(0.27, 4)
    expect(summary.byModel).toHaveLength(2)
    expect(summary.byModel[0]!.model).toBe('claude-opus-4-6')
    expect(summary.daily).toHaveLength(7)
    expect(summary.topSessions[0]!.id).toBe('s-1')
  })
})
