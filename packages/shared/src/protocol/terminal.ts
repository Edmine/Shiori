/**
 * Protocol types for Shiori's Integrated Terminal panel.
 */

export type TerminalShellKind = 'auto' | 'powershell' | 'bash' | 'cmd' | 'zsh'

export interface TerminalSessionInfo {
  id: string
  title: string
  cwd: string
  shell: string
  createdAt: number
  isRunning: boolean
  exitCode?: number | null
}

export interface TerminalOutputChunk {
  terminalId: string
  data: string
  stream: 'stdout' | 'stderr' | 'system'
  timestamp: number
}

export interface TerminalExitPayload {
  terminalId: string
  exitCode: number | null
  signal: string | null
}
