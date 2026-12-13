/**
 * Project Explorer Service
 *
 * Provides safe, root-confined directory tree listing, text file reading,
 * and `package.json` script discovery for Shiori's Project Explorer drawer.
 * Uses `realpath` verification to prevent symlink & path traversal escapes.
 */

import { existsSync } from 'node:fs'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  ProjectFilePreview,
  ProjectScriptItem,
  ProjectScriptsResult,
  ProjectTreeEntry,
} from '@craft-agent/shared/protocol'
import { isBinaryBuffer, normalizeLineEndings } from './git-diff'

const IGNORED_NAMES = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  '.DS_Store',
  'Thumbs.db',
])

const MAX_DIR_ENTRIES = 300
const MAX_PREVIEW_BYTES = 512 * 1024

const SENSITIVE_FILE_PATTERNS = [
  /(?:^|\/)\.env(?:\.[^/]+)?$/i,
  /(?:^|\/)\.ssh\//i,
  /(?:^|\/)\.gnupg\//i,
  /(?:^|\/)credentials\.json$/i,
  /(?:^|\/)secrets?\.(?:json|ya?ml|toml|env)$/i,
  /\.(?:pem|key|p12|pfx)$/i,
]

export function isSensitiveProjectFile(relPosixPath: string): boolean {
  return SENSITIVE_FILE_PATTERNS.some((re) => re.test(relPosixPath))
}

const EXT_TO_LANG: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'jsx',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.json': 'json',
  '.jsonc': 'jsonc',
  '.md': 'markdown',
  '.mdx': 'mdx',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.html': 'html',
  '.htm': 'html',
  '.xml': 'xml',
  '.svg': 'xml',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.kt': 'kotlin',
  '.rb': 'ruby',
  '.php': 'php',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.swift': 'swift',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.ps1': 'powershell',
  '.sql': 'sql',
  '.graphql': 'graphql',
  '.dockerfile': 'dockerfile',
}

export function detectLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('/dockerfile') || lower === 'dockerfile') return 'dockerfile'
  if (lower.endsWith('/makefile') || lower === 'makefile') return 'makefile'
  const ext = extname(lower)
  return EXT_TO_LANG[ext] || 'text'
}

/**
 * Resolve `relPosixPath` inside `rootDir` and verify both lexical and realpath confinement.
 */
async function resolveConfinedPath(
  rootDir: string,
  relPosixPath = '',
): Promise<{ absRoot: string; absTarget: string; relPosix: string } | null> {
  if (!rootDir || !existsSync(rootDir)) return null
  const absRoot = await realpath(resolve(rootDir)).catch(() => null)
  if (!absRoot) return null

  const cleanRel = relPosixPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const candidate = cleanRel ? resolve(absRoot, ...cleanRel.split('/')) : absRoot
  const lexicalRel = relative(absRoot, candidate)
  if (lexicalRel.startsWith('..') || isAbsolute(lexicalRel)) return null

  const realTarget = await realpath(candidate).catch(() => null)
  if (!realTarget) return null
  const realRel = relative(absRoot, realTarget)
  if (realRel.startsWith('..') || isAbsolute(realRel)) return null

  return {
    absRoot,
    absTarget: realTarget,
    relPosix: realRel ? realRel.split(sep).join('/') : '',
  }
}

export async function listProjectTree(
  rootDir: string,
  relDir = '',
): Promise<ProjectTreeEntry[]> {
  const confined = await resolveConfinedPath(rootDir, relDir)
  if (!confined) return []

  const dirents = await readdir(confined.absTarget, { withFileTypes: true }).catch(() => [])
  const entries: ProjectTreeEntry[] = []

  for (const d of dirents) {
    if (IGNORED_NAMES.has(d.name)) continue
    const absPath = join(confined.absTarget, d.name)
    const relPath = confined.relPosix ? `${confined.relPosix}/${d.name}` : d.name

    let isDir = d.isDirectory()
    let size: number | undefined
    if (d.isSymbolicLink()) {
      const targetStat = await stat(absPath).catch(() => null)
      if (!targetStat) continue
      // Verify symlink target stays inside rootDir
      const realLink = await realpath(absPath).catch(() => null)
      if (!realLink) continue
      const relCheck = relative(confined.absRoot, realLink)
      if (relCheck.startsWith('..') || isAbsolute(relCheck)) continue
      isDir = targetStat.isDirectory()
      if (!isDir) size = targetStat.size
    } else if (!isDir) {
      const st = await stat(absPath).catch(() => null)
      size = st?.size
    }

    entries.push({
      name: d.name,
      relativePath: relPath,
      absolutePath: absPath,
      type: isDir ? 'directory' : 'file',
      size,
    })
  }

  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })

  return entries.slice(0, MAX_DIR_ENTRIES)
}

export async function readProjectFile(
  rootDir: string,
  relativePath: string,
): Promise<ProjectFilePreview> {
  const confined = await resolveConfinedPath(rootDir, relativePath)
  if (!confined || !confined.relPosix) {
    return {
      ok: false,
      relativePath,
      content: '',
      language: 'text',
      size: 0,
      error: 'Invalid or out-of-bounds file path.',
    }
  }

  if (isSensitiveProjectFile(confined.relPosix)) {
    return {
      ok: false,
      relativePath: confined.relPosix,
      absolutePath: confined.absTarget,
      content: '',
      language: 'text',
      size: 0,
      error: 'Sensitive credential/key file preview is blocked for safety.',
    }
  }

  const st = await stat(confined.absTarget).catch(() => null)
  if (!st || !st.isFile()) {
    return {
      ok: false,
      relativePath: confined.relPosix,
      absolutePath: confined.absTarget,
      content: '',
      language: 'text',
      size: 0,
      error: 'File not found.',
    }
  }

  if (st.size > MAX_PREVIEW_BYTES) {
    return {
      ok: true,
      relativePath: confined.relPosix,
      absolutePath: confined.absTarget,
      content: '',
      language: detectLanguageFromPath(confined.relPosix),
      size: st.size,
      tooLarge: true,
    }
  }

  const buf = await readFile(confined.absTarget)
  if (isBinaryBuffer(buf)) {
    return {
      ok: true,
      relativePath: confined.relPosix,
      absolutePath: confined.absTarget,
      content: '',
      language: 'text',
      size: st.size,
      isBinary: true,
    }
  }

  return {
    ok: true,
    relativePath: confined.relPosix,
    absolutePath: confined.absTarget,
    content: normalizeLineEndings(buf.toString('utf8')),
    language: detectLanguageFromPath(confined.relPosix),
    size: st.size,
  }
}

export async function getProjectScripts(rootDir: string): Promise<ProjectScriptsResult> {
  if (!rootDir || !existsSync(rootDir)) {
    return { packageManager: 'npm', scripts: [] }
  }

  let packageManager: ProjectScriptsResult['packageManager'] = 'npm'
  if (existsSync(join(rootDir, 'bun.lock')) || existsSync(join(rootDir, 'bun.lockb'))) {
    packageManager = 'bun'
  } else if (existsSync(join(rootDir, 'pnpm-lock.yaml'))) {
    packageManager = 'pnpm'
  } else if (existsSync(join(rootDir, 'yarn.lock'))) {
    packageManager = 'yarn'
  }

  const pkgPath = join(rootDir, 'package.json')
  if (!existsSync(pkgPath)) {
    return { packageManager, scripts: [] }
  }

  try {
    const raw = await readFile(pkgPath, 'utf8')
    const pkg = JSON.parse(raw) as { scripts?: Record<string, unknown> }
    const scriptsObj = pkg?.scripts
    if (!scriptsObj || typeof scriptsObj !== 'object') {
      return { packageManager, scripts: [] }
    }

    const prefix = packageManager === 'yarn' ? 'yarn' : `${packageManager} run`
    const scripts: ProjectScriptItem[] = []
    for (const [name, cmd] of Object.entries(scriptsObj)) {
      if (typeof cmd !== 'string' || !cmd.trim()) continue
      scripts.push({
        name,
        command: cmd,
        runCmd: `${prefix} ${name}`,
      })
    }
    return { packageManager, scripts }
  } catch {
    return { packageManager, scripts: [] }
  }
}
