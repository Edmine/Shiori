import { describe, expect, it, afterEach } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  formatLedgerDate,
  loadDailyUsageLedger,
  recordDailyUsageDelta,
  scanPiSessionUsage,
} from '../usage-ledger'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {})
  }
})

describe('usage-ledger service', () => {
  it('records and serializes concurrent per-day usage deltas without losing entries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'shiori-ledger-'))
    tempDirs.push(root)

    const day1 = new Date('2026-12-13T10:00:00Z').getTime()
    const day2 = new Date('2026-12-14T10:00:00Z').getTime()

    await Promise.all([
      recordDailyUsageDelta(root, {
        sessionId: 'sess-a',
        inputTokens: 1000,
        outputTokens: 200,
        cacheReadTokens: 800,
        cacheCreationTokens: 0,
        costUsd: 0.05,
        timestamp: day1,
      }),
      recordDailyUsageDelta(root, {
        sessionId: 'sess-b',
        inputTokens: 2000,
        outputTokens: 300,
        cacheReadTokens: 1500,
        cacheCreationTokens: 100,
        costUsd: 0.1,
        timestamp: day1,
      }),
      recordDailyUsageDelta(root, {
        sessionId: 'sess-a',
        inputTokens: 500,
        outputTokens: 50,
        cacheReadTokens: 400,
        cacheCreationTokens: 0,
        costUsd: 0.02,
        timestamp: day2,
      }),
    ])

    const loaded = await loadDailyUsageLedger(root)
    const k1 = formatLedgerDate(day1)
    const k2 = formatLedgerDate(day2)

    expect(loaded[k1]?.inputTokens).toBe(3000)
    expect(loaded[k1]?.outputTokens).toBe(500)
    expect(loaded[k1]?.cacheReadTokens).toBe(2300)
    expect(loaded[k1]?.costUsd).toBeCloseTo(0.15, 5)
    expect(loaded[k1]?.sessionIds.sort()).toEqual(['sess-a', 'sess-b'])

    expect(loaded[k2]?.inputTokens).toBe(500)
    expect(loaded[k2]?.sessionIds).toEqual(['sess-a'])
  })

  it('scans .pi-sessions/*.jsonl for exact multi-call, multi-model, multi-day usage and deduplicates by id', async () => {
    const sessDir = await mkdtemp(join(tmpdir(), 'shiori-pi-scan-'))
    tempDirs.push(sessDir)
    const piDir = join(sessDir, '.pi-sessions')
    await mkdir(piDir, { recursive: true })

    const lines = [
      JSON.stringify({
        type: 'message',
        id: 'm-1',
        timestamp: '2026-12-13T10:00:00Z',
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          usage: { input: 5000, cacheRead: 45000, cacheWrite: 1000, output: 800, cost: { total: 0.05 } },
        },
      }),
      // Duplicate entry id in a branched/resumed file must not be double counted
      JSON.stringify({
        type: 'message',
        id: 'm-1',
        timestamp: '2026-12-13T10:00:00Z',
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          usage: { input: 5000, cacheRead: 45000, cacheWrite: 1000, output: 800, cost: { total: 0.05 } },
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'm-2',
        timestamp: '2026-12-14T10:00:00Z',
        message: {
          role: 'assistant',
          model: 'devin/gemini-4-neon',
          usage: { input: 10000, cacheRead: 90000, cacheWrite: 0, output: 1200, cost: { total: 0 } },
        },
      }),
    ]
    await writeFile(join(piDir, 'main.jsonl'), lines.join('\n') + '\n', 'utf8')

    const scanned = scanPiSessionUsage(sessDir)
    expect(scanned).not.toBeNull()
    expect(scanned!.callCount).toBe(2)
    expect(scanned!.uncachedInputTokens).toBe(15000)
    expect(scanned!.cacheReadTokens).toBe(135000)
    expect(scanned!.cacheCreationTokens).toBe(1000)
    expect(scanned!.effectiveInputTokens).toBe(151000)
    expect(scanned!.outputTokens).toBe(2000)
    expect(scanned!.costUsd).toBeCloseTo(0.05, 5)
    expect(scanned!.records.map((r) => r.model)).toEqual(['claude-sonnet-4-5', 'devin/gemini-4-neon'])
  })
})
