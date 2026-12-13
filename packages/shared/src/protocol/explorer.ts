/**
 * Protocol types for Shiori's Project Explorer drawer (file tree, code preview, quick scripts).
 */

export interface ProjectTreeEntry {
  name: string
  /** Repo/root-relative POSIX path */
  relativePath: string
  /** Absolute filesystem path */
  absolutePath: string
  type: 'directory' | 'file'
  size?: number
}

export interface ProjectFilePreview {
  ok: boolean
  relativePath: string
  absolutePath?: string
  content: string
  language: string
  size: number
  isBinary?: boolean
  tooLarge?: boolean
  error?: string
}

export interface ProjectScriptItem {
  name: string
  command: string
  /** Ready-to-run shell command (e.g. "bun run typecheck") */
  runCmd: string
}

export interface ProjectScriptsResult {
  packageManager: 'bun' | 'pnpm' | 'yarn' | 'npm'
  scripts: ProjectScriptItem[]
}
