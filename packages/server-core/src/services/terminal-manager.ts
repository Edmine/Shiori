/**
 * TerminalManager — Zero-native-addon cross-platform interactive shell manager.
 *
 * Spawns persistent interactive shells (PowerShell / Git Bash / CMD on Windows,
 * $SHELL / bash / sh on POSIX) bound to a session working directory, streams
 * stdout/stderr chunks to the owning RPC client, maintains a rolling output buffer,
 * and cleans up child process trees cleanly on kill or client disconnect.
 */

import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import type {
  TerminalExitPayload,
  TerminalOutputChunk,
  TerminalSessionInfo,
  TerminalShellKind,
} from '@craft-agent/shared/protocol'

const MAX_BUFFER_CHARS = 200_000
const MAX_TERMINALS_PER_CLIENT = 12

interface ManagedTerminal {
  id: string
  clientId: string
  title: string
  cwd: string
  shell: string
  shellKind: TerminalShellKind
  createdAt: number
  isRunning: boolean
  exitCode: number | null
  child: ChildProcess
  buffer: string
  /** Ignore exit events from a replaced child during interrupt/restart */
  superseded?: boolean
}

export interface TerminalCallbacks {
  onOutput: (clientId: string, chunk: TerminalOutputChunk) => void
  onExit: (clientId: string, payload: TerminalExitPayload) => void
}

function resolveShellCommand(kind: TerminalShellKind = 'auto'): {
  command: string
  args: string[]
  displayName: string
} {
  const isWin = process.platform === 'win32'

  if (isWin) {
    if (kind === 'cmd') {
      return {
        command: process.env.COMSPEC || 'cmd.exe',
        args: ['/Q', '/K', 'chcp 65001 >nul'],
        displayName: 'cmd',
      }
    }
    if (kind === 'bash') {
      const candidates = [
        process.env.CLAUDE_CODE_GIT_BASH_PATH,
        'C:\\Program Files\\Git\\bin\\bash.exe',
        'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
      ].filter((p): p is string => Boolean(p && existsSync(p)))
      if (candidates.length > 0) {
        return {
          command: candidates[0]!,
          args: ['--login', '-i'],
          displayName: 'bash',
        }
      }
    }
    // Default on Windows: PowerShell with UTF-8 output encoding
    return {
      command: 'powershell.exe',
      args: [
        '-NoLogo',
        '-NoProfile',
        '-NoExit',
        '-Command',
        '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8',
      ],
      displayName: 'powershell',
    }
  }

  // POSIX (macOS / Linux)
  if (kind === 'zsh' && existsSync('/bin/zsh')) {
    return { command: '/bin/zsh', args: ['-i'], displayName: 'zsh' }
  }
  if (kind === 'bash' && existsSync('/bin/bash')) {
    return { command: '/bin/bash', args: ['-i'], displayName: 'bash' }
  }
  const userShell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/bash'
  const fallback = existsSync(userShell) ? userShell : '/bin/sh'
  return {
    command: fallback,
    args: fallback.endsWith('/sh') ? [] : ['-i'],
    displayName: basename(fallback),
  }
}

function killProcessTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true }, () => {})
  } else {
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      try {
        child.kill('SIGTERM')
      } catch {}
    }
  }
}

export class TerminalManager {
  private terminals = new Map<string, ManagedTerminal>()
  private seq = 0

  constructor(private callbacks: TerminalCallbacks) {}

  private toInfo(term: ManagedTerminal): TerminalSessionInfo {
    return {
      id: term.id,
      title: term.title,
      cwd: term.cwd,
      shell: term.shell,
      createdAt: term.createdAt,
      isRunning: term.isRunning,
      exitCode: term.exitCode,
    }
  }

  private appendBuffer(term: ManagedTerminal, text: string): void {
    term.buffer += text
    if (term.buffer.length > MAX_BUFFER_CHARS) {
      term.buffer = term.buffer.slice(term.buffer.length - MAX_BUFFER_CHARS)
    }
  }

  private emitOutput(term: ManagedTerminal, data: string, stream: TerminalOutputChunk['stream']): void {
    if (!data) return
    this.appendBuffer(term, data)
    this.callbacks.onOutput(term.clientId, {
      terminalId: term.id,
      data,
      stream,
      timestamp: Date.now(),
    })
  }

  private spawnShell(cwd: string, shellKind: TerminalShellKind): { child: ChildProcess; displayName: string } {
    const resolved = resolveShellCommand(shellKind)
    const child = spawn(resolved.command, resolved.args, {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        FORCE_COLOR: '1',
        LANG: process.env.LANG || 'en_US.UTF-8',
      },
    })
    return { child, displayName: resolved.displayName }
  }

  private attachChildListeners(term: ManagedTerminal, child: ChildProcess): void {
    child.stdout?.on('data', (buf: Buffer) => {
      if (term.child !== child) return
      this.emitOutput(term, buf.toString('utf8'), 'stdout')
    })

    child.stderr?.on('data', (buf: Buffer) => {
      if (term.child !== child) return
      this.emitOutput(term, buf.toString('utf8'), 'stderr')
    })

    child.on('error', (err) => {
      if (term.child !== child) return
      this.emitOutput(term, `\n[Terminal error: ${err.message}]\n`, 'system')
    })

    child.on('exit', (exitCode, signal) => {
      if (term.child !== child || term.superseded) return
      term.isRunning = false
      term.exitCode = exitCode
      this.emitOutput(
        term,
        `\n[Process exited with code ${exitCode ?? 'null'}${signal ? ` (${signal})` : ''}]\n`,
        'system',
      )
      this.callbacks.onExit(term.clientId, {
        terminalId: term.id,
        exitCode,
        signal,
      })
    })
  }

  create(
    clientId: string,
    options?: { cwd?: string; shell?: TerminalShellKind; title?: string },
  ): TerminalSessionInfo {
    const currentCount = this.listForClient(clientId).length
    if (currentCount >= MAX_TERMINALS_PER_CLIENT) {
      throw new Error(`Maximum of ${MAX_TERMINALS_PER_CLIENT} concurrent terminals per client reached.`)
    }
    const safeCwd = options?.cwd && existsSync(options.cwd) ? options.cwd : homedir()
    const shellKind = options?.shell ?? 'auto'
    const id = `term-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    this.seq += 1

    const { child, displayName } = this.spawnShell(safeCwd, shellKind)
    const title = options?.title?.trim() || `${displayName} · ${basename(safeCwd) || safeCwd}`

    const term: ManagedTerminal = {
      id,
      clientId,
      title,
      cwd: safeCwd,
      shell: displayName,
      shellKind,
      createdAt: Date.now(),
      isRunning: true,
      exitCode: null,
      child,
      buffer: '',
    }

    this.terminals.set(id, term)
    this.attachChildListeners(term, child)
    return this.toInfo(term)
  }

  private getOwnedTerminal(terminalId: string, clientId?: string): ManagedTerminal | null {
    const term = this.terminals.get(terminalId)
    if (!term) return null
    if (clientId !== undefined && term.clientId !== clientId) return null
    return term
  }

  write(terminalId: string, data: string, clientId?: string): { ok: boolean; error?: string } {
    const term = this.getOwnedTerminal(terminalId, clientId)
    if (!term) return { ok: false, error: 'Terminal session not found or access denied.' }
    if (!term.isRunning || !term.child.stdin || term.child.stdin.destroyed) {
      return { ok: false, error: 'Terminal process is not running.' }
    }
    try {
      term.child.stdin.write(data, 'utf8')
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * Interrupt the currently running foreground command.
   * On POSIX we send SIGINT to the process group; on Windows (where piped stdin
   * cannot deliver console Ctrl+C signals reliably) we cleanly terminate the
   * process tree and spawn a fresh shell in the same cwd.
   */
  interrupt(terminalId: string, clientId?: string): { ok: boolean; error?: string } {
    const term = this.getOwnedTerminal(terminalId, clientId)
    if (!term) return { ok: false, error: 'Terminal session not found or access denied.' }

    if (process.platform !== 'win32' && term.isRunning && term.child.pid) {
      try {
        process.kill(-term.child.pid, 'SIGINT')
        this.emitOutput(term, '^C\n', 'system')
        return { ok: true }
      } catch {
        // Fall through to clean restart
      }
    }

    // Cleanly terminate previous tree and start a fresh shell in the same cwd
    const oldChild = term.child
    term.superseded = true
    killProcessTree(oldChild)

    const { child, displayName } = this.spawnShell(term.cwd, term.shellKind)
    term.child = child
    term.shell = displayName
    term.isRunning = true
    term.exitCode = null
    term.superseded = false
    this.attachChildListeners(term, child)
    this.emitOutput(term, '\n^C [Interrupted — fresh shell ready]\n', 'system')
    return { ok: true }
  }

  kill(terminalId: string, clientId?: string): { ok: boolean } {
    const term = this.getOwnedTerminal(terminalId, clientId)
    if (!term) return { ok: false }
    term.superseded = true
    killProcessTree(term.child)
    this.terminals.delete(terminalId)
    return { ok: true }
  }

  listForClient(clientId: string): TerminalSessionInfo[] {
    const result: TerminalSessionInfo[] = []
    for (const term of this.terminals.values()) {
      if (term.clientId === clientId) {
        result.push(this.toInfo(term))
      }
    }
    return result.sort((a, b) => a.createdAt - b.createdAt)
  }

  getBuffer(terminalId: string, clientId?: string): string {
    return this.getOwnedTerminal(terminalId, clientId)?.buffer ?? ''
  }

  cleanupClient(clientId: string): void {
    for (const [id, term] of this.terminals.entries()) {
      if (term.clientId === clientId) {
        term.superseded = true
        killProcessTree(term.child)
        this.terminals.delete(id)
      }
    }
  }

  disposeAll(): void {
    for (const term of this.terminals.values()) {
      term.superseded = true
      killProcessTree(term.child)
    }
    this.terminals.clear()
  }
}
