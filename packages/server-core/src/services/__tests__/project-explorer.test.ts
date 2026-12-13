import { describe, expect, it, afterEach } from 'bun:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  detectLanguageFromPath,
  getProjectScripts,
  listProjectTree,
  readProjectFile,
} from '../project-explorer'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('project-explorer service', () => {
  it('lists directories first, filters node_modules/.git, reads text files, and blocks traversal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'shiori-exp-'))
    tempDirs.push(root)

    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(root, 'src', 'app.tsx'), 'export const App = () => <div />\n', 'utf8')
    await writeFile(join(root, 'README.md'), '# Project\n', 'utf8')
    await writeFile(join(root, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0xff]))
    await writeFile(join(root, 'bun.lock'), '', 'utf8')
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'demo', scripts: { dev: 'vite', test: 'bun test' } }),
      'utf8',
    )

    const entries = await listProjectTree(root)
    expect(entries.map((e) => e.name)).toContain('src')
    expect(entries.map((e) => e.name)).not.toContain('node_modules')
    expect(entries[0]!.type).toBe('directory')

    const preview = await readProjectFile(root, 'src/app.tsx')
    expect(preview.ok).toBe(true)
    expect(preview.language).toBe('tsx')
    expect(preview.content).toContain('export const App')

    const binPreview = await readProjectFile(root, 'bin.dat')
    expect(binPreview.ok).toBe(true)
    expect(binPreview.isBinary).toBe(true)

    // Traversal attempt must be blocked
    const escape = await readProjectFile(root, '../../etc/passwd')
    expect(escape.ok).toBe(false)

    // Sensitive credential files must be blocked from plaintext preview
    await writeFile(join(root, '.env'), 'SECRET_KEY=topsecret\n', 'utf8')
    await writeFile(join(root, 'server.pem'), '-----BEGIN PRIVATE KEY-----\n', 'utf8')
    expect((await readProjectFile(root, '.env')).ok).toBe(false)
    expect((await readProjectFile(root, 'server.pem')).ok).toBe(false)

    // Scripts discovery with bun.lock detection
    const scripts = await getProjectScripts(root)
    expect(scripts.packageManager).toBe('bun')
    expect(scripts.scripts).toHaveLength(2)
    expect(scripts.scripts[0]!.runCmd).toBe('bun run dev')
    expect(detectLanguageFromPath('Dockerfile')).toBe('dockerfile')
  })
})
