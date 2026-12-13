/**
 * Checkpoint & Rewind Service
 *
 * Captures lightweight, non-invasive Git shadow tree snapshots using an isolated
 * temporary GIT_INDEX_FILE (`git add -A` + `git write-tree`), never modifying
 * the repository's real `.git/index`, `HEAD`, branches, or `git stash`.
 *
 * Persists per-session checkpoint metadata in `<sessionFolderPath>/checkpoints.json`.
 */

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rmdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  CheckpointChangedFile,
  CheckpointFileChangeKind,
  SessionCheckpoint,
} from '@craft-agent/shared/protocol'
import { parseNumstatZ } from './git-diff'

const CHECKPOINTS_FILENAME = 'checkpoints.json'
const MAX_CHECKPOINTS_PER_SESSION = 80
const GIT_CP_TIMEOUT_MS = 12_000
const GIT_CP_MAX_BUFFER = 8 * 1024 * 1024

// Per-session mutex to serialize read-modify-write cycles on checkpoints.json
const checkpointWriteLocks = new Map<string, Promise<void>>()

function withCheckpointLock<T>(sessionFolderPath: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(sessionFolderPath)
  const prev = checkpointWriteLocks.get(key) ?? Promise.resolve()
  const result = prev.then(fn, fn)
  const settled = result.then(
    () => {},
    () => {},
  )
  checkpointWriteLocks.set(key, settled)
  void settled.finally(() => {
    if (checkpointWriteLocks.get(key) === settled) {
      checkpointWriteLocks.delete(key)
    }
  })
  return result
}

interface ExecGitOptions {
  env?: NodeJS.ProcessEnv
  input?: Buffer | string
  timeoutMs?: number
}

interface ExecGitResult {
  ok: boolean
  stdout: Buffer
  stderr: string
}

function execGit(dir: string, args: string[], options?: ExecGitOptions): Promise<ExecGitResult> {
  return new Promise((done) => {
    const child = execFile(
      'git',
      ['-C', dir, '-c', 'core.autocrlf=false', '-c', 'core.quotepath=false', ...args],
      {
        timeout: options?.timeoutMs ?? GIT_CP_TIMEOUT_MS,
        maxBuffer: GIT_CP_MAX_BUFFER,
        encoding: 'buffer',
        windowsHide: true,
        env: options?.env ? { ...process.env, ...options.env } : process.env,
      },
      (error, stdout, stderr) => {
        done({
          ok: !error,
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ''),
          stderr: Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? ''),
        })
      },
    )

    if (options?.input !== undefined && child.stdin) {
      child.stdin.write(options.input)
      child.stdin.end()
    }
  })
}

export function generateCheckpointId(): string {
  return `cp-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

function getCheckpointsFilePath(sessionFolderPath: string): string {
  return join(sessionFolderPath, CHECKPOINTS_FILENAME)
}

export async function loadSessionCheckpoints(sessionFolderPath: string): Promise<SessionCheckpoint[]> {
  const filePath = getCheckpointsFilePath(sessionFolderPath)
  if (!existsSync(filePath)) return []
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed as SessionCheckpoint[]
  } catch {
    return []
  }
}

async function writeCheckpointsAtomic(
  sessionFolderPath: string,
  checkpoints: SessionCheckpoint[],
): Promise<void> {
  await mkdir(sessionFolderPath, { recursive: true })
  const trimmed =
    checkpoints.length > MAX_CHECKPOINTS_PER_SESSION
      ? checkpoints.slice(checkpoints.length - MAX_CHECKPOINTS_PER_SESSION)
      : checkpoints
  const filePath = getCheckpointsFilePath(sessionFolderPath)
  const tmpPath = `${filePath}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tmpPath, JSON.stringify(trimmed, null, 2), 'utf8')
  await rename(tmpPath, filePath)
}

export async function saveSessionCheckpoints(
  sessionFolderPath: string,
  checkpoints: SessionCheckpoint[],
): Promise<void> {
  return withCheckpointLock(sessionFolderPath, () =>
    writeCheckpointsAtomic(sessionFolderPath, checkpoints),
  )
}

export async function appendSessionCheckpoint(
  sessionFolderPath: string,
  checkpoint: SessionCheckpoint,
): Promise<SessionCheckpoint[]> {
  return withCheckpointLock(sessionFolderPath, async () => {
    const existing = await loadSessionCheckpoints(sessionFolderPath)
    const next = [...existing, checkpoint]
    await writeCheckpointsAtomic(sessionFolderPath, next)
    return next
  })
}

export interface GitSnapshotResult {
  repoRoot: string
  treeHash: string
  headCommit?: string
  branch?: string
}

/**
 * Resolve the Git repository top-level root for `dirPath`, or return null if not inside a repo.
 */
export async function resolveGitRepoRoot(dirPath?: string): Promise<string | null> {
  if (!dirPath || !existsSync(dirPath)) return null
  const res = await execGit(dirPath, ['rev-parse', '--show-toplevel'])
  if (!res.ok) return null
  const root = res.stdout.toString('utf8').trim()
  return root || null
}

/**
 * Capture a Git tree SHA-1 representing the entire working directory state
 * (tracked changes + untracked non-ignored files) without touching the real `.git/index`.
 */
export async function captureGitTreeSnapshot(dirPath?: string): Promise<GitSnapshotResult | null> {
  const repoRoot = await resolveGitRepoRoot(dirPath)
  if (!repoRoot) return null

  const tmpIndexPath = join(tmpdir(), `shiori-cp-idx-${Date.now()}-${randomBytes(4).toString('hex')}`)
  const env = { GIT_INDEX_FILE: tmpIndexPath }

  try {
    // Check if HEAD exists (brand-new unborn repo has no HEAD commit yet)
    const headRes = await execGit(repoRoot, ['rev-parse', '--verify', 'HEAD'])
    const headCommit = headRes.ok ? headRes.stdout.toString('utf8').trim() || undefined : undefined

    const branchRes = await execGit(repoRoot, ['symbolic-ref', '--short', 'HEAD'])
    const branch = branchRes.ok ? branchRes.stdout.toString('utf8').trim() || undefined : undefined

    if (headCommit) {
      const readTree = await execGit(repoRoot, ['read-tree', headCommit], { env })
      if (!readTree.ok) return null
    }

    // Stage all tracked modifications, deletions, and non-ignored untracked files into the temp index
    const addRes = await execGit(repoRoot, ['add', '-A'], { env })
    if (!addRes.ok) return null

    const writeTree = await execGit(repoRoot, ['write-tree'], { env })
    if (!writeTree.ok) return null

    const treeHash = writeTree.stdout.toString('utf8').trim()
    if (!treeHash) return null

    return { repoRoot, treeHash, headCommit, branch }
  } finally {
    await rm(tmpIndexPath, { force: true }).catch(() => {})
  }
}

interface TreeDiffEntry {
  status: 'A' | 'M' | 'D' | 'T'
  path: string
}

/**
 * Parse `git diff-tree -r --name-status -z --no-renames <fromTree> <toTree>`.
 */
export function parseDiffTreeNameStatusZ(raw: string): TreeDiffEntry[] {
  if (!raw) return []
  const tokens = raw.split('\0')
  const entries: TreeDiffEntry[] = []
  let i = 0
  while (i + 1 < tokens.length) {
    const statusToken = tokens[i]
    const filePath = tokens[i + 1]
    i += 2
    if (!statusToken || !filePath) continue
    const code = statusToken[0]
    if (code === 'A' || code === 'M' || code === 'D' || code === 'T') {
      entries.push({ status: code, path: filePath })
    }
  }
  return entries
}

function mapStatusToAction(code: TreeDiffEntry['status']): CheckpointFileChangeKind {
  if (code === 'A') return 'added'
  if (code === 'D') return 'deleted'
  return 'modified'
}

/**
 * Compute what files will change if we rewind `repoRoot` from its current working tree
 * back to `targetTreeHash`.
 */
export async function previewGitTreeRewind(
  repoRoot: string,
  targetTreeHash: string,
): Promise<{
  files: CheckpointChangedFile[]
  totalAdditions: number
  totalDeletions: number
  currentTreeHash?: string
  error?: string
}> {
  const verify = await execGit(repoRoot, ['cat-file', '-t', targetTreeHash])
  if (!verify.ok || verify.stdout.toString('utf8').trim() !== 'tree') {
    return {
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      error: 'Snapshot Git tree object is no longer available (may have been garbage collected).',
    }
  }

  const current = await captureGitTreeSnapshot(repoRoot)
  if (!current) {
    return {
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      error: 'Unable to inspect current working tree.',
    }
  }

  if (current.treeHash === targetTreeHash) {
    return {
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      currentTreeHash: current.treeHash,
    }
  }

  const [nameStatusRes, numstatRes] = await Promise.all([
    execGit(repoRoot, ['diff-tree', '-r', '--name-status', '-z', '--no-renames', current.treeHash, targetTreeHash]),
    execGit(repoRoot, ['diff-tree', '-r', '--numstat', '-z', '--no-renames', current.treeHash, targetTreeHash]),
  ])

  if (!nameStatusRes.ok) {
    return {
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      currentTreeHash: current.treeHash,
      error: nameStatusRes.stderr.trim() || 'Failed to compute checkpoint diff.',
    }
  }

  const entries = parseDiffTreeNameStatusZ(nameStatusRes.stdout.toString('utf8'))
  const numstats = numstatRes.ok ? parseNumstatZ(numstatRes.stdout.toString('utf8')) : new Map()

  let totalAdditions = 0
  let totalDeletions = 0
  const files: CheckpointChangedFile[] = entries.map((entry) => {
    const stat = numstats.get(entry.path)
    const additions = stat?.additions ?? 0
    const deletions = stat?.deletions ?? 0
    totalAdditions += additions
    totalDeletions += deletions
    return {
      path: entry.path,
      action: mapStatusToAction(entry.status),
      additions,
      deletions,
      isBinary: stat?.isBinary ?? false,
    }
  })

  return {
    files,
    totalAdditions,
    totalDeletions,
    currentTreeHash: current.treeHash,
  }
}

function resolveSafeRepoFile(repoRoot: string, relPosixPath: string): string | null {
  const absRoot = resolve(repoRoot)
  const absTarget = resolve(absRoot, ...relPosixPath.split('/'))
  const rel = relative(absRoot, absTarget)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  // Never touch anything inside .git
  const firstSegment = rel.split(sep)[0]
  if (firstSegment === '.git') return null
  return absTarget
}

async function pruneEmptyParentDirs(repoRoot: string, filePath: string): Promise<void> {
  const absRoot = resolve(repoRoot)
  let current = dirname(filePath)
  while (current !== absRoot && current.startsWith(absRoot + sep)) {
    try {
      await rmdir(current)
      current = dirname(current)
    } catch {
      // Directory not empty or cannot be removed — stop climbing
      break
    }
  }
}

/**
 * Restore the working directory of `repoRoot` to match `targetTreeHash`.
 * Only touches files that actually differ between the current tree and `targetTreeHash`,
 * preserving mtime of untouched files and never touching the real `.git/index` or `HEAD`.
 */
export async function restoreGitTreeSnapshot(
  repoRoot: string,
  targetTreeHash: string,
): Promise<{ ok: boolean; filesRestored: number; error?: string }> {
  const preview = await previewGitTreeRewind(repoRoot, targetTreeHash)
  if (preview.error) {
    return { ok: false, filesRestored: 0, error: preview.error }
  }
  if (preview.files.length === 0) {
    return { ok: true, filesRestored: 0 }
  }

  const toDelete: string[] = []
  const toCheckout: string[] = []

  for (const file of preview.files) {
    if (file.action === 'deleted') {
      toDelete.push(file.path)
    } else {
      toCheckout.push(file.path)
    }
  }

  // 1. Delete files that did not exist in the target snapshot
  for (const relPath of toDelete) {
    const absPath = resolveSafeRepoFile(repoRoot, relPath)
    if (!absPath) continue
    await rm(absPath, { force: true })
    await pruneEmptyParentDirs(repoRoot, absPath)
  }

  // 2. Materialize modified/restored files from targetTreeHash using a temporary index
  if (toCheckout.length > 0) {
    const tmpIndexPath = join(tmpdir(), `shiori-cp-restore-${Date.now()}-${randomBytes(4).toString('hex')}`)
    const env = { GIT_INDEX_FILE: tmpIndexPath }
    try {
      const readRes = await execGit(repoRoot, ['read-tree', targetTreeHash], { env })
      if (!readRes.ok) {
        return {
          ok: false,
          filesRestored: toDelete.length,
          error: readRes.stderr.trim() || 'Failed to read target snapshot tree.',
        }
      }

      const stdinBuf = Buffer.from(toCheckout.join('\0') + '\0', 'utf8')
      const checkoutRes = await execGit(
        repoRoot,
        ['checkout-index', '-f', '-z', '--stdin'],
        { env, input: stdinBuf },
      )
      if (!checkoutRes.ok) {
        return {
          ok: false,
          filesRestored: toDelete.length,
          error: checkoutRes.stderr.trim() || 'Failed to checkout files from snapshot.',
        }
      }
    } finally {
      await rm(tmpIndexPath, { force: true }).catch(() => {})
    }
  }

  return { ok: true, filesRestored: preview.files.length }
}
