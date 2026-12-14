/**
 * Daily Usage Ledger & Pi Session Transcript Scanner
 *
 * 1. `scanPiSessionUsage`: scans `<sessionFolder>/.pi-sessions/*.jsonl` (with
 *    in-memory file mtime+size caching and entry-ID deduplication) to extract
 *    exact per-API-call input, output, cacheRead, cacheWrite, cost, model, and
 *    calendar date across all historical and active Pi sessions.
 * 2. `recordDailyUsageDelta` / `loadDailyUsageLedger`: persists incremental
 *    per-turn deltas for non-Pi backends (e.g. Claude SDK) in
 *    `<workspaceRoot>/telemetry-daily.json`.
 */

import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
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

export interface PiCallUsageRecord {
  date: string
  model: string
  uncachedInput: number
  cacheRead: number
  cacheWrite: number
  effectiveInput: number
  output: number
  costUsd: number
}

export interface PiSessionScannedUsage {
  callCount: number
  uncachedInputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  effectiveInputTokens: number
  outputTokens: number
  costUsd: number
  records: PiCallUsageRecord[]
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

// Per-file parsed cache keyed by absolute path -> { mtimeMs, size, entries }
interface CachedPiFile {
  mtimeMs: number
  size: number
  entries: Array<{ dedupKey: string; record: PiCallUsageRecord }>
}

const piFileCache = new Map<string, CachedPiFile>()

function parsePiTranscriptFile(
  filePath: string,
  fallbackModel: string,
  fallbackDate: string,
): Array<{ dedupKey: string; record: PiCallUsageRecord }> {
  let st: { mtimeMs: number; size: number }
  try {
    st = statSync(filePath)
  } catch {
    return []
  }

  const cached = piFileCache.get(filePath)
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.entries
  }

  const entries: Array<{ dedupKey: string; record: PiCallUsageRecord }> = []
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch {
    return []
  }

  for (const line of raw.split('\n')) {
    if (!line || !line.includes('"usage"')) continue
    try {
      const obj = JSON.parse(line) as {
        id?: string
        type?: string
        timestamp?: string | number
        message?: {
          model?: string
          timestamp?: number | string
          usage?: {
            input?: number
            output?: number
            cacheRead?: number
            cacheWrite?: number
            cost?: { total?: number }
          }
        }
        usage?: {
          input?: number
          output?: number
          cacheRead?: number
          cacheWrite?: number
          cost?: { total?: number }
        }
      }
      const u = obj?.message?.usage ?? obj?.usage
      if (!u || typeof u.input !== 'number') continue

      const uncachedInput = Math.max(0, u.input || 0)
      const cacheRead = Math.max(0, u.cacheRead || 0)
      const cacheWrite = Math.max(0, u.cacheWrite || 0)
      const output = Math.max(0, u.output || 0)
      const costUsd = Math.max(0, u.cost?.total || 0)
      const effectiveInput = uncachedInput + cacheRead + cacheWrite
      if (effectiveInput === 0 && output === 0 && costUsd === 0) continue

      const rawTs = obj.message?.timestamp ?? obj.timestamp
      let date = fallbackDate
      if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
        date = formatLedgerDate(rawTs)
      } else if (typeof rawTs === 'string') {
        const parsedMs = Date.parse(rawTs)
        if (Number.isFinite(parsedMs)) date = formatLedgerDate(parsedMs)
      }

      const model = obj.message?.model || fallbackModel || 'default'
      const dedupKey = obj.id
        ? `id:${obj.id}`
        : `ts:${String(rawTs ?? '')}:${uncachedInput}:${cacheRead}:${output}`

      entries.push({
        dedupKey,
        record: {
          date,
          model,
          uncachedInput,
          cacheRead,
          cacheWrite,
          effectiveInput,
          output,
          costUsd,
        },
      })
    } catch {
      // Skip malformed partial lines
    }
  }

  piFileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, entries })
  return entries
}

/**
 * Scan `<sessionFolderPath>/.pi-sessions/*.jsonl` for exact per-API-call token & cost usage.
 * Returns `null` when the session has no Pi transcript usage records (e.g. Claude SDK sessions).
 */
export function scanPiSessionUsage(
  sessionFolderPath: string,
  fallbackModel = 'default',
  fallbackTimestamp = Date.now(),
): PiSessionScannedUsage | null {
  const piDir = join(sessionFolderPath, '.pi-sessions')
  if (!existsSync(piDir)) return null

  let fileNames: string[]
  try {
    fileNames = readdirSync(piDir).filter((f) => f.endsWith('.jsonl')).sort()
  } catch {
    return null
  }
  if (fileNames.length === 0) return null

  const fallbackDate = formatLedgerDate(fallbackTimestamp)
  const seenKeys = new Set<string>()
  const records: PiCallUsageRecord[] = []

  let uncachedInputTokens = 0
  let cacheReadTokens = 0
  let cacheCreationTokens = 0
  let effectiveInputTokens = 0
  let outputTokens = 0
  let costUsd = 0

  for (const name of fileNames) {
    const fileEntries = parsePiTranscriptFile(join(piDir, name), fallbackModel, fallbackDate)
    for (const item of fileEntries) {
      if (seenKeys.has(item.dedupKey)) continue
      seenKeys.add(item.dedupKey)
      const r = item.record
      records.push(r)
      uncachedInputTokens += r.uncachedInput
      cacheReadTokens += r.cacheRead
      cacheCreationTokens += r.cacheWrite
      effectiveInputTokens += r.effectiveInput
      outputTokens += r.output
      costUsd += r.costUsd
    }
  }

  if (records.length === 0) return null

  return {
    callCount: records.length,
    uncachedInputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    effectiveInputTokens,
    outputTokens,
    costUsd,
    records,
  }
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
