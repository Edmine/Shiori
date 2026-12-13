import { describe, expect, it, afterEach } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  commitGitChanges,
  discardGitFile,
  getGitStatusSummary,
  stageGitFiles,
  unstageGitFiles,
} from '../git-diff'

const tempDirs: string[] = []

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'shiori-git-actions-'))
  tempDirs.push(dir)
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true })
  execFileSync('git', ['config', 'user.email', 'test@shiori.local'], { cwd: dir, windowsHide: true })
  execFileSync('git', ['config', 'user.name', 'Shiori Test'], { cwd: dir, windowsHide: true })
  await writeFile(join(dir, 'a.txt'), 'hello\n', 'utf8')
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

describe('git-diff interactive actions', () => {
  it('stages, unstages, discards tracked/untracked files, and commits changes', async () => {
    const repo = await makeTempRepo()

    // Modify tracked file & add untracked file
    await writeFile(join(repo, 'a.txt'), 'hello world\n', 'utf8')
    await writeFile(join(repo, 'temp.txt'), 'throwaway\n', 'utf8')

    // Stage single file
    expect((await stageGitFiles(repo, ['a.txt'])).ok).toBe(true)
    let status = await getGitStatusSummary(repo)
    expect(status.files.find((f) => f.path === 'a.txt')?.staged).toBe(true)
    expect(status.files.find((f) => f.path === 'temp.txt')?.staged).toBe(false)

    // Unstage single file
    expect((await unstageGitFiles(repo, ['a.txt'])).ok).toBe(true)
    status = await getGitStatusSummary(repo)
    expect(status.files.find((f) => f.path === 'a.txt')?.staged).toBe(false)

    // Discard untracked file deletes it safely
    expect((await discardGitFile(repo, 'temp.txt', 'untracked')).ok).toBe(true)
    expect(existsSync(join(repo, 'temp.txt'))).toBe(false)

    // Discard tracked file restores HEAD
    expect((await discardGitFile(repo, 'a.txt', 'modified')).ok).toBe(true)
    expect((await readFile(join(repo, 'a.txt'), 'utf8')).replace(/\r\n/g, '\n')).toBe('hello\n')

    // Make a new change and commit with stageAll=true
    await writeFile(join(repo, 'a.txt'), 'committed change\n', 'utf8')
    const commitRes = await commitGitChanges(repo, 'feat: update a.txt with 中文说明', true)
    expect(commitRes.ok).toBe(true)
    expect(commitRes.commitHash).toBeTruthy()

    status = await getGitStatusSummary(repo)
    expect(status.files).toHaveLength(0)
  })
})
