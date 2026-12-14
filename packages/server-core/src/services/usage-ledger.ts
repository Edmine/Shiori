/**
 * Daily Usage Ledger Service
 *
 * Persists accurate per-turn usage deltas by local calendar date (`YYYY-MM-DD`)
 * inside `<workspaceRoot>/telemetry-daily.json` so multi-day sessions never shift
 * historical usage into today when reopened.
 */

import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const LEDGER_FILENAME = 'telemetry-daily.json'
const MAX_LEDGER_DAYS = 90

export interface DailyLedgerBucket {
  date: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  costUsd: number
  /** Unique session IDs active on this day */
  sessionIds: string[]
}

export interface UsageLedgerFile {
  version: 1
  days: Record<string, DailyLedgerBucket>
}

export interface UsageLedgerDelta {
  sessionId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  costUsd: number
  timestamp?: number
}

const ledgerLocks = new Map<string, Promise<void>>()

function withLedgerLock<T>(workspaceRootPath: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(workspaceRootPath)
  const prev = ledgerLocks.get(key) ?? Promise.resolve()
  const result = prev.then(fn, fn)
  const settled = result.then(
    () => {},
    () => {},
  )
  ledgerLocks.set(key, settled)
  void settled.finally(() => {
    if (ledgerLocks.get(key) === settled) ledgerLocks.delete(key)
  })
  return result
}

export function formatLedgerDate(ts: number): string {
  const d = new Date(ts)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export async function loadDailyUsageLedger(workspaceRootPath: string): Promise<Record<string, DailyLedgerBucket>> {
  const filePath = join(workspaceRootPath, LEDGER_FILENAME)
  if (!existsSync(filePath)) return {}
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<UsageLedgerFile>
    if (!parsed || typeof parsed.days !== 'object' || !parsed.days) return {}
    return parsed.days
  } catch {
    return {}
  }
}

export async function recordDailyUsageDelta(
  workspaceRootPath: string,
  delta: UsageLedgerDelta,
): Promise<void> {
  const totalDelta = delta.inputTokens + delta.outputTokens + delta.cacheReadTokens
  if (totalDelta <= 0 && delta.costUsd <= 0) return

  return withLedgerLock(workspaceRootPath, async () => {
    const days = await loadDailyUsageLedger(workspaceRootPath)
    const dateKey = formatLedgerDate(delta.timestamp ?? Date.now())
    const bucket: DailyLedgerBucket = days[dateKey] ?? {
      date: dateKey,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 0,
      sessionIds: [],
    }

    bucket.inputTokens += Math.max(0, delta.inputTokens)
    bucket.outputTokens += Math.max(0, delta.outputTokens)
    bucket.cacheReadTokens += Math.max(0, delta.cacheReadTokens)
    bucket.cacheCreationTokens += Math.max(0, delta.cacheCreationTokens)
    bucket.costUsd += Math.max(0, delta.costUsd)
    if (delta.sessionId && !bucket.sessionIds.includes(delta.sessionId)) {
      bucket.sessionIds.push(delta.sessionId)
    }
    days[dateKey] = bucket

    // Prune beyond retention window
    const sortedKeys = Object.keys(days).sort()
    if (sortedKeys.length > MAX_LEDGER_DAYS) {
      for (const oldKey of sortedKeys.slice(0, sortedKeys.length - MAX_LEDGER_DAYS)) {
        delete days[oldKey]
      }
    }

    await mkdir(workspaceRootPath, { recursive: true })
    const filePath = join(workspaceRootPath, LEDGER_FILENAME)
    const tmpPath = `${filePath}.${randomBytes(4).toString('hex')}.tmp`
    const payload: UsageLedgerFile = { version: 1, days }
    await writeFile(tmpPath, JSON.stringify(payload, null, 2), 'utf8')
    await rename(tmpPath, filePath)
  })
}
