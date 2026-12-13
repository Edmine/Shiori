import { describe, expect, it, afterEach } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendSessionCheckpoint,
  captureGitTreeSnapshot,
  generateCheckpointId,
  loadSessionCheckpoints,
  previewGitTreeRewind,
  restoreGitTreeSnapshot,
} from '../checkpoints'

const tempDirs: string[] = []

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'shiori-cp-test-'))
  tempDirs.push(dir)
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true })
  execFileSync('git', ['config', 'user.email', 'test@shiori.local'], { cwd: dir, windowsHide: true })
  execFileSync('git', ['config', 'user.name', 'Shiori Test'], { cwd: dir, windowsHide: true })
  await writeFile(join(dir, 'README.md'), '# Initial\nline 2\n', 'utf8')
  await writeFile(join(dir, '.gitignore'), 'ignored.log\n', 'utf8')
  execFileSync('git', ['add', '-A'], { cwd: dir, windowsHide: true })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true })
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('checkpoints service', () => {
  it('captures working tree (tracked + untracked, ignoring .gitignore) without mutating real .git/index', async () => {
    const repo = await makeTempRepo()

    // Stage one file in the REAL index, modify another in working tree, add an untracked & an ignored file
    await writeFile(join(repo, 'staged.txt'), 'staged v1\n', 'utf8')
    execFileSync('git', ['add', 'staged.txt'], { cwd: repo, windowsHide: true })
    await writeFile(join(repo, 'README.md'), '# Modified\nline 2\n', 'utf8')
    await writeFile(join(repo, 'notes-中文.txt'), '你好 Shiori\n', 'utf8')
    await writeFile(join(repo, 'ignored.log'), 'should not be tracked\n', 'utf8')

    const snap1 = await captureGitTreeSnapshot(repo)
    expect(snap1).not.toBeNull()
    expect(snap1!.treeHash).toMatch(/^[0-9a-f]{40}$/)

    // Verify real git index was NOT polluted with notes-中文.txt or README.md
    const stagedList = execFileSync('git', ['diff', '--cached', '--name-only'], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true,
    }).trim()
    expect(stagedList).toBe('staged.txt')

    // Now simulate an agent turn: edit README, delete notes-中文.txt, create nested/new-file.ts
    await writeFile(join(repo, 'README.md'), '# Broken by agent\n', 'utf8')
    await rm(join(repo, 'notes-中文.txt'))
    await mkdir(join(repo, 'src', 'nested'), { recursive: true })
    await writeFile(join(repo, 'src', 'nested', 'new-file.ts'), 'export const x = 1\n', 'utf8')

    // Preview rewind back to snap1
    const preview = await previewGitTreeRewind(repo, snap1!.treeHash)
    expect(preview.error).toBeUndefined()
    const byPath = new Map(preview.files.map((f) => [f.path, f]))
    expect(byPath.get('README.md')?.action).toBe('modified')
    expect(byPath.get('notes-中文.txt')?.action).toBe('added')
    expect(byPath.get('src/nested/new-file.ts')?.action).toBe('deleted')
    expect(byPath.has('ignored.log')).toBe(false)

    // Execute restore
    const result = await restoreGitTreeSnapshot(repo, snap1!.treeHash)
    expect(result.ok).toBe(true)
    expect(result.filesRestored).toBe(3)

    // Verify working tree restored accurately
    expect(await readFile(join(repo, 'README.md'), 'utf8')).toBe('# Modified\nline 2\n')
    expect(await readFile(join(repo, 'notes-中文.txt'), 'utf8')).toBe('你好 Shiori\n')
    expect(existsSync(join(repo, 'src', 'nested', 'new-file.ts'))).toBe(false)
    // Empty nested directories pruned
    expect(existsSync(join(repo, 'src'))).toBe(false)
    // Ignored file untouched
    expect(await readFile(join(repo, 'ignored.log'), 'utf8')).toBe('should not be tracked\n')
  })

  it('persists and reloads session checkpoints metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shiori-cp-meta-'))
    tempDirs.push(dir)

    const cp = {
      id: generateCheckpointId(),
      sessionId: 'sess-1',
      messageId: 'msg-1',
      turnIndex: 1,
      label: 'Add auth middleware',
      promptText: 'Add auth middleware to express app',
      createdAt: Date.now(),
      messageCountBefore: 0,
    }
    await appendSessionCheckpoint(dir, cp)
    const loaded = await loadSessionCheckpoints(dir)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]!.id).toBe(cp.id)
    expect(loaded[0]!.label).toBe('Add auth middleware')

    // Concurrent writes must serialize cleanly without losing any checkpoint
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        appendSessionCheckpoint(dir, {
          ...cp,
          id: `cp-concurrent-${i}`,
          turnIndex: i + 2,
          label: `Concurrent ${i}`,
        }),
      ),
    )
    const afterConcurrent = await loadSessionCheckpoints(dir)
    expect(afterConcurrent).toHaveLength(7)
  })
})
