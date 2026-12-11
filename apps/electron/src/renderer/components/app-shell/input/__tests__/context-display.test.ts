import { describe, expect, it } from 'bun:test'
import { getContextDisplay, getContextDisplayLabels } from '../context-display'

describe('truthful context occupancy', () => {
  it('uses the resolved compaction window and does not cap over-limit usage at 99%', () => {
    expect(getContextDisplay({ inputTokens: 900000, contextUsage: {
      usedTokens: 419000, limitTokens: 200000, limitKind: 'compaction', isEstimate: false, isStale: false, canCompact: true,
    } }, 1000000)).toMatchObject({ usedTokens: 419000, limitTokens: 200000, limitKind: 'compaction', percent: 210, canCompact: true, showWarning: true })
  })
  it('never restores legacy pre-compaction counts when a snapshot is unknown/stale', () => {
    expect(getContextDisplay({ inputTokens: 419000, contextUsage: {
      usedTokens: null, limitKind: 'context', isEstimate: true, isStale: true, canCompact: true,
    } }, 1000000)).toMatchObject({ usedTokens: null, limitTokens: null, percent: null, isStale: true, showWarning: false })
  })
  it('treats legacy counts as estimates against model capacity, never invented policy/capability', () => {
    expect(getContextDisplay({ inputTokens: 180000 }, 200000)).toMatchObject({ percent: 90, limitKind: 'context', isEstimate: true, canCompact: false })
  })
  it('shows fresh zero and supports a real post-compaction drop', () => {
    expect(getContextDisplay({ contextUsage: { usedTokens: 0, limitTokens: 200000, limitKind: 'context', isEstimate: false, isStale: false, canCompact: false } })).toMatchObject({ visible: true, usedTokens: 0, percent: 0 })
    expect(getContextDisplay({ contextUsage: { usedTokens: 12000, limitTokens: 200000, limitKind: 'compaction', isEstimate: true, isStale: false, canCompact: true } })).toMatchObject({ percent: 6, showWarning: false })
  })
  it('does not invent a limit for snapshots or show a stale count as a live warning', () => {
    expect(getContextDisplay({ contextUsage: { usedTokens: 419000, limitKind: 'compaction', isEstimate: false, isStale: true, canCompact: false } }, 200000)).toMatchObject({ limitTokens: null, percent: null, showWarning: false })
    expect(getContextDisplay(undefined, 200000).visible).toBe(false)
  })

  it('surfaces smart context optimization savings and shadow pre-warm readiness', () => {
    const display = getContextDisplay({
      contextUsage: {
        usedTokens: 96_000,
        limitTokens: 180_000,
        limitKind: 'compaction',
        isEstimate: true,
        isStale: false,
        canCompact: true,
        optimization: { savedTokens: 18_400, foldedItems: 7, shadowReady: true },
      },
    })
    expect(display.optimization).toEqual({ savedTokens: 18_400, foldedItems: 7, shadowReady: true })

    const labels = getContextDisplayLabels(display, (key, opts) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    )
    expect(labels.optimizationSaved).toContain('chat.contextUsage.smartSaved')
    expect(labels.optimizationSaved).toContain('"count":7')
    expect(labels.shadowReady).toBe('chat.contextUsage.shadowReady')
  })

  it('computes real prompt cache hit rate from provider cacheReadTokens / inputTokens', () => {
    const display = getContextDisplay({
      inputTokens: 100_000,
      cacheReadTokens: 86_000,
      contextUsage: {
        usedTokens: 42_000,
        limitTokens: 200_000,
        limitKind: 'compaction',
        isEstimate: true,
        isStale: false,
        canCompact: true,
      },
    })
    expect(display.cacheHitPercent).toBe(86)
    expect(display.cacheReadTokens).toBe(86_000)

    const labels = getContextDisplayLabels(display, (key, opts) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    )
    expect(labels.cacheHit).toContain('chat.contextUsage.cacheHit')
    expect(labels.cacheHit).toContain('"percent":86')

    // Zero or absent cacheReadTokens yields null / empty label
    const noCache = getContextDisplay({ inputTokens: 50_000, cacheReadTokens: 0 })
    expect(noCache.cacheHitPercent).toBeNull()
  })
})
