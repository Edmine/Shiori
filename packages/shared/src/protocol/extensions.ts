/**
 * Protocol types for Shiori's User-Level Pi Extensions loader & visibility UI.
 */

export interface UserExtensionEntry {
  /** Absolute filesystem path to the extension file or folder */
  path: string
  /** Display filename / basename */
  name: string
  /** Slash command names registered by this extension (when loaded in a live Pi session) */
  commands: string[]
  /** True when actively loaded in at least one running Pi session */
  loaded: boolean
}

export interface UserExtensionDiagnostic {
  path: string
  message: string
  severity: 'error' | 'warning'
}

export interface UserExtensionsStatus {
  /** Resolved `<config>/agent` directory path */
  agentDir: string
  /** Parent `<config>` directory path (for "Open folder" fallback before `<config>/agent` exists) */
  configDir: string
  /** Whether `<config>/agent` currently exists on disk (existence = opt-in enabled) */
  exists: boolean
  /** Whether `SHIORI_DISABLE_EXTENSIONS=1` is set in the environment */
  disabledByEnv: boolean
  /** Number of currently running Pi agent subprocesses reporting runtime status */
  activePiSessions: number
  /** Discovered on-disk and/or actively loaded user extensions */
  extensions: UserExtensionEntry[]
  /** Runtime warnings reported by Pi's DefaultResourceLoader */
  warnings: UserExtensionDiagnostic[]
  /** Runtime load errors reported by Pi's DefaultResourceLoader */
  errors: UserExtensionDiagnostic[]
}

export interface ReloadExtensionsResult {
  ok: boolean
  reloadedSessions: number
  status: UserExtensionsStatus
  error?: string
}
