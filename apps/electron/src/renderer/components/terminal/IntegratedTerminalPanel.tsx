/**
 * IntegratedTerminalPanel — Persistent multi-tab interactive terminal for Shiori.
 *
 * - Automatically starts in the active session's workingDirectory / worktree
 * - Real-time streaming stdout/stderr with lightweight ANSI SGR color rendering
 * - Command history (↑ / ↓), Ctrl+C interrupt/restart, Ctrl+L clear
 * - One-click "Send to Shiori" (sends selected output or last 50 lines for debugging)
 */

import * as React from 'react'
import {
  Eraser,
  FolderSync,
  Plus,
  Send,
  Square,
  TerminalSquare,
  X,
} from 'lucide-react'
import type {
  TerminalOutputChunk,
  TerminalSessionInfo,
  TerminalShellKind,
} from '@craft-agent/shared/protocol'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'

export interface IntegratedTerminalPanelProps {
  /** Session working directory to open new terminals in */
  cwd?: string
  /** Current panel height in px */
  height: number
  /** Drag handle callback to resize height */
  onStartResize: (e: React.MouseEvent) => void
  /** Close/collapse the terminal panel */
  onClose: () => void
  /** Dispatch a debugging prompt with terminal output directly into the chat */
  onSendToChat?: (prompt: string) => void
  /** Optional one-shot command dispatched from Project Explorer quick scripts */
  pendingCommand?: { id: number; command: string } | null
  onPendingCommandConsumed?: (id: number) => void
}

interface AnsiSpan {
  text: string
  className?: string
}

const ANSI_FG_CLASSES: Record<number, string> = {
  30: 'text-zinc-500',
  31: 'text-rose-500 dark:text-rose-400',
  32: 'text-emerald-600 dark:text-emerald-400',
  33: 'text-amber-600 dark:text-amber-400',
  34: 'text-sky-600 dark:text-sky-400',
  35: 'text-purple-600 dark:text-purple-400',
  36: 'text-cyan-600 dark:text-cyan-400',
  37: 'text-foreground/90',
  90: 'text-zinc-400 dark:text-zinc-500',
  91: 'text-rose-400',
  92: 'text-emerald-400',
  93: 'text-amber-300',
  94: 'text-sky-400',
  95: 'text-purple-400',
  96: 'text-cyan-300',
  97: 'text-foreground',
}

// Strip non-SGR control sequences (OSC, cursor moves) and parse SGR color codes cleanly
function parseAnsiToSpans(raw: string): AnsiSpan[] {
  // Remove OSC sequences (\x1b]...\x07 or \x1b]...\x1b\\) and CSI non-m sequences
  const cleaned = raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')

  const regex = /\x1b\[([0-9;]*)m/g
  const spans: AnsiSpan[] = []
  let lastIndex = 0
  let fgClass = ''
  let bold = false
  let dim = false

  let match: RegExpExecArray | null
  while ((match = regex.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      const text = cleaned.slice(lastIndex, match.index)
      const cls = [fgClass, bold && 'font-semibold', dim && 'opacity-65'].filter(Boolean).join(' ')
      spans.push({ text, className: cls || undefined })
    }
    const codes = (match[1] || '0').split(';').map((n) => parseInt(n, 10) || 0)
    for (const code of codes) {
      if (code === 0) {
        fgClass = ''
        bold = false
        dim = false
      } else if (code === 1) {
        bold = true
      } else if (code === 2) {
        dim = true
      } else if (code === 22) {
        bold = false
        dim = false
      } else if (code === 39) {
        fgClass = ''
      } else if (ANSI_FG_CLASSES[code]) {
        fgClass = ANSI_FG_CLASSES[code]!
      }
    }
    lastIndex = regex.lastIndex
  }

  if (lastIndex < cleaned.length) {
    const text = cleaned.slice(lastIndex)
    const cls = [fgClass, bold && 'font-semibold', dim && 'opacity-65'].filter(Boolean).join(' ')
    spans.push({ text, className: cls || undefined })
  }

  return spans
}

function stripAnsi(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r\n/g, '\n')
}

interface OutputEntry {
  id: number
  stream: TerminalOutputChunk['stream']
  data: string
}

export function IntegratedTerminalPanel({
  cwd,
  height,
  onStartResize,
  onClose,
  onSendToChat,
  pendingCommand,
  onPendingCommandConsumed,
}: IntegratedTerminalPanelProps) {
  const [tabs, setTabs] = React.useState<TerminalSessionInfo[]>([])
  const [activeId, setActiveId] = React.useState<string | null>(null)
  const [outputs, setOutputs] = React.useState<Record<string, OutputEntry[]>>({})
  const [commandInput, setCommandInput] = React.useState('')
  const [history, setHistory] = React.useState<string[]>([])
  const [historyIdx, setHistoryIdx] = React.useState<number>(-1)
  const [shellKind, setShellKind] = React.useState<TerminalShellKind>('auto')

  const outputRef = React.useRef<HTMLDivElement>(null)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const entrySeqRef = React.useRef(1)
  const autoCreatedRef = React.useRef(false)

  const createNewTab = React.useCallback(
    async (preferredShell?: TerminalShellKind) => {
      try {
        const info = await window.electronAPI.createTerminal({
          cwd,
          shell: preferredShell ?? shellKind,
        })
        setTabs((prev) => [...prev, info])
        setActiveId(info.id)
        setOutputs((prev) => ({ ...prev, [info.id]: [] }))
        window.setTimeout(() => inputRef.current?.focus(), 30)
      } catch (err) {
        toast.error('启动终端失败', { description: err instanceof Error ? err.message : String(err) })
      }
    },
    [cwd, shellKind],
  )

  // Hydrate existing client terminals or auto-create the first one on mount
  React.useEffect(() => {
    let cancelled = false
    window.electronAPI
      .listTerminals()
      .then(async (existing) => {
        if (cancelled) return
        if (existing.length > 0) {
          setTabs(existing)
          setActiveId((prev) => (prev && existing.some((t) => t.id === prev) ? prev : existing[0]!.id))
          // Load buffered output for each existing terminal
          const hydrated: Record<string, OutputEntry[]> = {}
          await Promise.all(
            existing.map(async (t) => {
              const buf = await window.electronAPI.getTerminalBuffer(t.id)
              hydrated[t.id] = buf
                ? [{ id: entrySeqRef.current++, stream: 'stdout', data: buf }]
                : []
            }),
          )
          if (!cancelled) setOutputs((prev) => ({ ...hydrated, ...prev }))
        } else if (!autoCreatedRef.current) {
          autoCreatedRef.current = true
          await createNewTab()
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [createNewTab])

  // Subscribe to streaming terminal output and exit events
  React.useEffect(() => {
    const unsubOut = window.electronAPI.onTerminalOutput((chunk) => {
      setOutputs((prev) => {
        const list = prev[chunk.terminalId] ?? []
        const next = [...list, { id: entrySeqRef.current++, stream: chunk.stream, data: chunk.data }]
        // Cap chunk count per tab to keep DOM snappy
        const trimmed = next.length > 400 ? next.slice(next.length - 400) : next
        return { ...prev, [chunk.terminalId]: trimmed }
      })
    })
    const unsubExit = window.electronAPI.onTerminalExit((payload) => {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === payload.terminalId
            ? { ...t, isRunning: false, exitCode: payload.exitCode }
            : t,
        ),
      )
    })
    return () => {
      unsubOut()
      unsubExit()
    }
  }, [])

  const activeTab = React.useMemo(
    () => tabs.find((t) => t.id === activeId) ?? null,
    [tabs, activeId],
  )
  const activeEntries = activeId ? outputs[activeId] ?? [] : []

  // Auto-scroll to bottom when new output arrives (unless user has text selected)
  React.useEffect(() => {
    const el = outputRef.current
    if (!el) return
    const sel = window.getSelection()
    if (sel && sel.toString().length > 0 && el.contains(sel.anchorNode)) return
    el.scrollTop = el.scrollHeight
  }, [activeEntries.length, activeId])

  const handleSendCommand = async (rawCmd: string) => {
    if (!activeId) return
    const cmd = rawCmd.trim()
    // Local `clear` / `cls` convenience
    if (cmd === 'clear' || cmd === 'cls') {
      setOutputs((prev) => ({ ...prev, [activeId]: [] }))
      setCommandInput('')
      return
    }
    if (cmd) {
      setHistory((prev) => (prev[prev.length - 1] === cmd ? prev : [...prev.slice(-99), cmd]))
    }
    setHistoryIdx(-1)
    setCommandInput('')
    setOutputs((prev) => ({
      ...prev,
      [activeId]: [
        ...(prev[activeId] ?? []),
        { id: entrySeqRef.current++, stream: 'system', data: `❯ ${rawCmd}\n` },
      ],
    }))
    const res = await window.electronAPI.writeTerminal(activeId, `${rawCmd}\n`)
    if (!res.ok) {
      toast.error('发送命令失败', { description: res.error })
    }
  }

  // Execute one-shot commands dispatched from Project Explorer quick scripts
  const consumedCmdIdRef = React.useRef<number>(0)
  React.useEffect(() => {
    if (!pendingCommand || !activeId) return
    if (consumedCmdIdRef.current === pendingCommand.id) return
    consumedCmdIdRef.current = pendingCommand.id
    void handleSendCommand(pendingCommand.command)
    onPendingCommandConsumed?.(pendingCommand.id)
  }, [pendingCommand, activeId, onPendingCommandConsumed])

  const handleInterrupt = async () => {
    if (!activeId) return
    const res = await window.electronAPI.interruptTerminal(activeId)
    if (!res.ok) {
      toast.error('中断失败', { description: res.error })
    } else {
      setTabs((prev) => prev.map((t) => (t.id === activeId ? { ...t, isRunning: true, exitCode: null } : t)))
    }
  }

  const handleKillTab = async (id: string) => {
    await window.electronAPI.killTerminal(id)
    setTabs((prev) => {
      const remaining = prev.filter((t) => t.id !== id)
      if (activeId === id) {
        setActiveId(remaining[remaining.length - 1]?.id ?? null)
      }
      return remaining
    })
    setOutputs((prev) => {
      const copy = { ...prev }
      delete copy[id]
      return copy
    })
  }

  const handleClear = () => {
    if (!activeId) return
    setOutputs((prev) => ({ ...prev, [activeId]: [] }))
  }

  const handleSendOutputToShiori = () => {
    if (!onSendToChat || !activeTab) return
    const sel = window.getSelection()?.toString().trim()
    let snippet = sel
    if (!snippet) {
      const combined = stripAnsi(activeEntries.map((e) => e.data).join(''))
      const lines = combined.split('\n').filter((l) => l.trim().length > 0)
      snippet = lines.slice(-50).join('\n').trim()
    }
    if (!snippet) {
      toast.info('终端里还没有可发送的输出')
      return
    }
    const prompt = [
      `我在内置终端（目录 \`${activeTab.cwd}\`，Shell \`${activeTab.shell}\`）中遇到了以下输出/报错，请帮我分析原因并给出修复方案：`,
      '',
      '```text',
      snippet.slice(-6000),
      '```',
    ].join('\n')
    onSendToChat(prompt)
    toast.success(sel ? '已将选中的终端输出发给 Shiori' : '已将最近终端日志发给 Shiori')
  }

  const dirShortName = React.useMemo(() => {
    const dir = activeTab?.cwd || cwd || '~'
    const parts = dir.replace(/[\\/]+$/, '').split(/[\\/]/)
    return parts[parts.length - 1] || dir
  }, [activeTab?.cwd, cwd])

  const dirMismatch = Boolean(
    cwd &&
      activeTab &&
      activeTab.cwd.replace(/[\\/]+$/, '').toLowerCase() !== cwd.replace(/[\\/]+$/, '').toLowerCase(),
  )

  const handleSyncCwd = async () => {
    if (!activeId || !cwd) return
    const escaped = cwd.replace(/"/g, '\\"')
    await handleSendCommand(`cd "${escaped}"`)
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeId
          ? { ...t, cwd, title: `${t.shell} · ${cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd}` }
          : t,
      ),
    )
  }

  return (
    <section
      aria-label="内置终端"
      style={{ height }}
      className="relative shrink-0 border-t border-subtle bg-sunken/70 flex flex-col min-h-[140px]"
    >
      {/* Top resize sash */}
      <div
        role="separator"
        aria-orientation="horizontal"
        onMouseDown={onStartResize}
        className="absolute inset-x-0 -top-1 z-20 h-2 cursor-row-resize hover:bg-accent/25 transition-colors"
      />

      {/* Tab & Action Header */}
      <div className="shrink-0 flex h-8 items-center justify-between gap-2 border-b border-subtle bg-paper/75 px-2.5">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          <TerminalSquare className="size-3.5 shrink-0 text-accent mr-0.5" />
          {tabs.map((tab) => {
            const isActive = tab.id === activeId
            return (
              <div
                key={tab.id}
                onClick={() => setActiveId(tab.id)}
                className={cn(
                  'group inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11.5px] transition-colors cursor-pointer shrink-0',
                  isActive
                    ? 'bg-accent-tint text-accent font-medium'
                    : 'text-tertiary hover:bg-fill-hover hover:text-foreground',
                )}
              >
                <span
                  className={cn(
                    'size-1.5 rounded-full shrink-0',
                    tab.isRunning ? 'bg-emerald-500' : 'bg-zinc-400',
                  )}
                />
                <span className="max-w-[140px] truncate">{tab.title}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    void handleKillTab(tab.id)
                  }}
                  aria-label="关闭终端标签"
                  className="opacity-60 hover:opacity-100 hover:text-rose-500 cursor-pointer"
                >
                  <X className="size-3" />
                </button>
              </div>
            )
          })}
          <select
            value={shellKind}
            onChange={(e) => setShellKind(e.target.value as TerminalShellKind)}
            aria-label="选择 Shell 类型"
            className="h-6 rounded border border-subtle bg-paper px-1 text-[10.5px] text-foreground outline-none [color-scheme:inherit]"
          >
            <option value="auto">默认 Shell</option>
            <option value="powershell">PowerShell</option>
            <option value="bash">Bash</option>
            <option value="cmd">CMD</option>
          </select>
          <button
            type="button"
            onClick={() => void createNewTab()}
            title="新建终端标签"
            className="inline-grid size-6 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer shrink-0"
          >
            <Plus className="size-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {dirMismatch && (
            <button
              type="button"
              onClick={() => void handleSyncCwd()}
              title={`切换终端目录到当前会话：${cwd}`}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/12 px-2 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition-colors cursor-pointer"
            >
              <FolderSync className="size-3" />
              <span>切到当前目录</span>
            </button>
          )}
          {onSendToChat && activeTab && (
            <button
              type="button"
              onClick={handleSendOutputToShiori}
              title="将选中输出（或最近 50 行日志）发给 Shiori 排错"
              className="inline-flex h-6 items-center gap-1 rounded-md border border-accent/30 bg-accent-tint/70 px-2 text-[11px] font-medium text-accent hover:bg-accent-tint transition-colors cursor-pointer"
            >
              <Send className="size-3" />
              <span>发给 Shiori 排错</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleInterrupt()}
            disabled={!activeTab}
            title="中断当前命令 (Ctrl+C)"
            className="inline-grid size-6 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-rose-500 disabled:opacity-40 cursor-pointer"
          >
            <Square className="size-3" />
          </button>
          <button
            type="button"
            onClick={handleClear}
            disabled={!activeTab}
            title="清空输出 (Ctrl+L)"
            className="inline-grid size-6 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground disabled:opacity-40 cursor-pointer"
          >
            <Eraser className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="收起终端 (Ctrl+`)"
            aria-label="收起终端"
            className="inline-grid size-6 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Streaming Output Viewport */}
      <div
        ref={outputRef}
        onClick={() => {
          const sel = window.getSelection()?.toString()
          if (!sel) inputRef.current?.focus()
        }}
        className="flex-1 min-h-0 overflow-y-auto px-3 py-2 font-mono text-[12px] leading-relaxed select-text"
      >
        {!activeTab ? (
          <div className="flex h-full items-center justify-center text-xs text-tertiary">
            点击左上角「+」新建终端
          </div>
        ) : activeEntries.length === 0 ? (
          <div className="text-[11.5px] text-tertiary">
            终端已就绪 · <span className="text-foreground/75">{activeTab.cwd}</span> ({activeTab.shell})
          </div>
        ) : (
          <pre className="whitespace-pre-wrap break-words font-mono text-[12px] m-0">
            {activeEntries.map((entry) => {
              if (entry.stream === 'system') {
                return (
                  <span key={entry.id} className="text-accent font-medium">
                    {entry.data}
                  </span>
                )
              }
              const spans = parseAnsiToSpans(entry.data)
              return (
                <React.Fragment key={entry.id}>
                  {spans.map((span, idx) => (
                    <span
                      key={`${entry.id}-${idx}`}
                      className={cn(
                        entry.stream === 'stderr' && !span.className && 'text-rose-500/90 dark:text-rose-400/90',
                        span.className,
                      )}
                    >
                      {span.text}
                    </span>
                  ))}
                </React.Fragment>
              )
            })}
          </pre>
        )}
      </div>

      {/* Command Input Row */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void handleSendCommand(commandInput)
        }}
        className="shrink-0 flex items-center gap-2 border-t border-subtle bg-paper px-3 py-1.5"
      >
        <span className="shrink-0 font-mono text-[11.5px] text-accent font-semibold select-none">
          {dirShortName} ❯
        </span>
        <input
          ref={inputRef}
          type="text"
          disabled={!activeTab}
          value={commandInput}
          onChange={(e) => setCommandInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              if (history.length === 0) return
              e.preventDefault()
              const nextIdx = historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1)
              setHistoryIdx(nextIdx)
              setCommandInput(history[nextIdx] ?? '')
            } else if (e.key === 'ArrowDown') {
              if (historyIdx === -1) return
              e.preventDefault()
              const nextIdx = historyIdx + 1
              if (nextIdx >= history.length) {
                setHistoryIdx(-1)
                setCommandInput('')
              } else {
                setHistoryIdx(nextIdx)
                setCommandInput(history[nextIdx] ?? '')
              }
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
              e.preventDefault()
              handleClear()
            } else if (e.ctrlKey && e.key.toLowerCase() === 'c' && !commandInput) {
              e.preventDefault()
              void handleInterrupt()
            }
          }}
          placeholder="输入命令后回车执行…（↑/↓ 历史，Ctrl+C 中断，Ctrl+L 清屏）"
          className="flex-1 min-w-0 bg-transparent font-mono text-[12px] text-foreground outline-none placeholder:text-tertiary"
        />
      </form>
    </section>
  )
}
