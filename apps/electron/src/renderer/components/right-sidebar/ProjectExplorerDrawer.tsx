/**
 * ProjectExplorerDrawer — Project File Tree, Code Preview & Quick Script Runner for Shiori.
 *
 * - Lazily explores the session's `workingDirectory` (auto-filters .git / node_modules)
 * - Fast filename search via `window.electronAPI.searchFiles`
 * - Syntax-highlighted code viewer (`ShikiCodeViewer`)
 * - Select any lines of code → floating Ask-Shiori bar (Explain / Refactor / Quote)
 * - Auto-discovers `package.json` scripts → one-click run in Shiori's Integrated Terminal
 */

import * as React from 'react'
import {
  AtSign,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  FileCode2,
  Folder,
  FolderOpen,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react'
import { Spinner } from '@craft-agent/ui'
import { toast } from 'sonner'
import type {
  ProjectFilePreview,
  ProjectScriptItem,
  ProjectTreeEntry,
} from '@craft-agent/shared/protocol'
import { ShikiCodeViewer } from '@/components/shiki/ShikiCodeViewer'
import { cn } from '@/lib/utils'

export interface ProjectExplorerDrawerProps {
  rootDir?: string
  onOpenFile?: (absolutePath: string) => void
  onMentionFile?: (relativePath: string) => void
  onSendPrompt?: (prompt: string) => void
  onRunInTerminal?: (command: string) => void
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function ProjectExplorerDrawer({
  rootDir,
  onOpenFile,
  onMentionFile,
  onSendPrompt,
  onRunInTerminal,
}: ProjectExplorerDrawerProps) {
  const [treeCache, setTreeCache] = React.useState<Record<string, ProjectTreeEntry[]>>({})
  const [expandedDirs, setExpandedDirs] = React.useState<Set<string>>(() => new Set())
  const [loadingDirs, setLoadingDirs] = React.useState<Set<string>>(() => new Set())
  const [selectedFile, setSelectedFile] = React.useState<string | null>(null)
  const [preview, setPreview] = React.useState<ProjectFilePreview | null>(null)
  const [loadingPreview, setLoadingPreview] = React.useState(false)

  // File quick search
  const [query, setQuery] = React.useState('')
  const [searchHits, setSearchHits] = React.useState<ProjectTreeEntry[]>([])
  const [searching, setSearching] = React.useState(false)

  // Quick package.json scripts
  const [scripts, setScripts] = React.useState<ProjectScriptItem[]>([])
  const [scriptsExpanded, setScriptsExpanded] = React.useState(true)

  // Code selection state for "Ask Shiori about selected code"
  const [selectedSnippet, setSelectedSnippet] = React.useState('')
  const codeWrapRef = React.useRef<HTMLDivElement>(null)

  const loadDirectory = React.useCallback(
    async (relDir: string) => {
      if (!rootDir) return
      setLoadingDirs((prev) => new Set(prev).add(relDir))
      try {
        const entries = await window.electronAPI.listProjectTree(rootDir, relDir)
        setTreeCache((prev) => ({ ...prev, [relDir]: entries }))
      } catch {
        setTreeCache((prev) => ({ ...prev, [relDir]: [] }))
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev)
          next.delete(relDir)
          return next
        })
      }
    },
    [rootDir],
  )

  const loadRootAndScripts = React.useCallback(async () => {
    if (!rootDir) return
    setTreeCache({})
    setExpandedDirs(new Set())
    setSelectedFile(null)
    setPreview(null)
    setSelectedSnippet('')
    await Promise.all([
      loadDirectory(''),
      window.electronAPI
        .getProjectScripts(rootDir)
        .then((res) => setScripts(res.scripts))
        .catch(() => setScripts([])),
    ])
  }, [rootDir, loadDirectory])

  React.useEffect(() => {
    void loadRootAndScripts()
  }, [loadRootAndScripts])

  // Debounced filename search
  React.useEffect(() => {
    const trimmed = query.trim()
    if (!rootDir || !trimmed) {
      setSearchHits([])
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = window.setTimeout(async () => {
      try {
        const results = await window.electronAPI.searchFiles(rootDir, trimmed)
        if (!cancelled) {
          setSearchHits(
            results
              .filter((r) => r.type === 'file')
              .slice(0, 40)
              .map((r) => ({
                name: r.name,
                relativePath: r.relativePath,
                absolutePath: r.path,
                type: 'file',
              })),
          )
        }
      } catch {
        if (!cancelled) setSearchHits([])
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 160)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [rootDir, query])

  // Load code preview when selectedFile changes
  React.useEffect(() => {
    if (!rootDir || !selectedFile) {
      setPreview(null)
      setSelectedSnippet('')
      return
    }
    let cancelled = false
    setLoadingPreview(true)
    setSelectedSnippet('')
    window.electronAPI
      .readProjectFile(rootDir, selectedFile)
      .then((res) => {
        if (!cancelled) setPreview(res)
      })
      .catch((err) => {
        if (!cancelled) {
          setPreview({
            ok: false,
            relativePath: selectedFile,
            content: '',
            language: 'text',
            size: 0,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false)
      })
    return () => {
      cancelled = true
    }
  }, [rootDir, selectedFile])

  const handleToggleDir = (relDir: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(relDir)) {
        next.delete(relDir)
      } else {
        next.add(relDir)
        if (!treeCache[relDir]) {
          void loadDirectory(relDir)
        }
      }
      return next
    })
  }

  const handleCodeMouseUp = () => {
    const sel = window.getSelection()
    const el = codeWrapRef.current
    if (!sel || !el) {
      setSelectedSnippet('')
      return
    }
    const text = sel.toString().trim()
    if (text && el.contains(sel.anchorNode)) {
      setSelectedSnippet(text.slice(0, 4000))
    } else {
      setSelectedSnippet('')
    }
  }

  const handleAskSnippet = (mode: 'explain' | 'refactor') => {
    if (!onSendPrompt || !selectedFile || !selectedSnippet) return
    const lang = preview?.language || ''
    const header =
      mode === 'explain'
        ? `请解释 \`${selectedFile}\` 中以下这段代码的作用、关键逻辑与潜在边界情况：`
        : `请审阅并优化/重构 \`${selectedFile}\` 中的以下这段代码（保持原有语义、提升可读性与健壮性）：`
    const prompt = `${header}\n\n\`\`\`${lang}\n${selectedSnippet}\n\`\`\``
    onSendPrompt(prompt)
    setSelectedSnippet('')
    window.getSelection()?.removeAllRanges()
    toast.success(mode === 'explain' ? '已发送代码片段给 Shiori 解释' : '已发送代码片段给 Shiori 重构')
  }

  const renderTreeLevel = (relDir: string, depth: number): React.ReactNode => {
    const entries = treeCache[relDir]
    if (!entries) return null
    return entries.map((entry) => {
      const isDir = entry.type === 'directory'
      const isOpen = expandedDirs.has(entry.relativePath)
      const isDirLoading = loadingDirs.has(entry.relativePath)
      const isSelected = !isDir && selectedFile === entry.relativePath

      return (
        <React.Fragment key={entry.relativePath}>
          <button
            type="button"
            onClick={() => (isDir ? handleToggleDir(entry.relativePath) : setSelectedFile(entry.relativePath))}
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            className={cn(
              'flex w-full items-center gap-1.5 pr-2.5 py-1 text-left text-[12px] transition-colors cursor-pointer',
              isSelected
                ? 'bg-accent-tint/90 text-foreground font-medium'
                : 'text-foreground/85 hover:bg-fill-hover',
            )}
          >
            {isDir ? (
              isDirLoading ? (
                <Spinner className="size-3 shrink-0 text-tertiary" />
              ) : isOpen ? (
                <ChevronDown className="size-3 shrink-0 text-tertiary" />
              ) : (
                <ChevronRight className="size-3 shrink-0 text-tertiary" />
              )
            ) : (
              <span className="size-3 shrink-0" />
            )}
            {isDir ? (
              isOpen ? (
                <FolderOpen className="size-3.5 shrink-0 text-accent" />
              ) : (
                <Folder className="size-3.5 shrink-0 text-tertiary" />
              )
            ) : (
              <FileCode2 className="size-3.5 shrink-0 text-tertiary" />
            )}
            <span className="truncate flex-1 min-w-0">{entry.name}</span>
          </button>
          {isDir && isOpen && renderTreeLevel(entry.relativePath, depth + 1)}
        </React.Fragment>
      )
    })
  }

  if (!rootDir) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center text-xs text-tertiary">
        <Code2 className="size-6 opacity-40" />
        <p>请先在底部选择一个项目工作目录</p>
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Quick Scripts Runner Bar (from package.json) */}
      {scripts.length > 0 && onRunInTerminal && (
        <div className="shrink-0 border-b border-subtle bg-surface-paper/60 px-3 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setScriptsExpanded((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-tertiary hover:text-foreground cursor-pointer"
            >
              {scriptsExpanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              <span>快捷脚本 ({scripts.length})</span>
            </button>
            <button
              type="button"
              onClick={() => void loadRootAndScripts()}
              title="刷新目录与脚本"
              className="inline-grid size-5 place-items-center rounded text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
            >
              <RefreshCw className="size-3" />
            </button>
          </div>
          {scriptsExpanded && (
            <div className="mt-1.5 flex flex-wrap gap-1 max-h-20 overflow-y-auto">
              {scripts.slice(0, 16).map((s) => (
                <button
                  key={s.name}
                  type="button"
                  title={`${s.runCmd}\n→ ${s.command}`}
                  onClick={() => onRunInTerminal(s.runCmd)}
                  className="inline-flex items-center gap-1 rounded-md border border-subtle bg-surface px-2 py-0.5 font-mono text-[10.5px] text-foreground hover:border-accent/60 hover:bg-accent-tint/50 hover:text-accent transition-colors cursor-pointer"
                >
                  <Play className="size-2.5 text-emerald-600 dark:text-emerald-400" />
                  <span>{s.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Search bar */}
      <div className="shrink-0 border-b border-subtle px-2.5 py-1.5 bg-surface-paper/40 flex items-center gap-1.5">
        <div className="flex h-7 flex-1 items-center gap-1.5 rounded-md border border-subtle bg-surface-paper px-2 focus-within:border-accent/60">
          <Search className="size-3.5 shrink-0 text-tertiary" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索项目文件…"
            className="h-full w-full min-w-0 bg-transparent text-[12px] text-foreground outline-none placeholder:text-tertiary"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="inline-grid size-4 place-items-center text-tertiary hover:text-foreground cursor-pointer"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
        {scripts.length === 0 && (
          <button
            type="button"
            onClick={() => void loadRootAndScripts()}
            title="刷新文件树"
            className="inline-grid size-7 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
          >
            <RefreshCw className="size-3.5" />
          </button>
        )}
      </div>

      {/* File Tree / Search Results */}
      <div className="shrink-0 max-h-[34%] overflow-y-auto border-b border-subtle py-1">
        {query.trim() ? (
          searching ? (
            <div className="flex items-center justify-center py-4 gap-1.5 text-xs text-tertiary">
              <Spinner className="size-3" />
              <span>搜索中…</span>
            </div>
          ) : searchHits.length === 0 ? (
            <div className="py-4 text-center text-xs text-tertiary">没有匹配的文件</div>
          ) : (
            searchHits.map((hit) => (
              <button
                key={hit.relativePath}
                type="button"
                onClick={() => setSelectedFile(hit.relativePath)}
                className={cn(
                  'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] cursor-pointer',
                  selectedFile === hit.relativePath
                    ? 'bg-accent-tint/90 text-foreground font-medium'
                    : 'text-foreground/85 hover:bg-fill-hover',
                )}
              >
                <FileCode2 className="size-3.5 shrink-0 text-tertiary" />
                <span className="truncate font-mono text-[11.5px]">{hit.relativePath}</span>
              </button>
            ))
          )
        ) : (
          renderTreeLevel('', 0)
        )}
      </div>

      {/* Code Preview Viewport */}
      <div className="flex-1 min-h-0 flex flex-col bg-surface-paper">
        {selectedFile && (
          <div className="shrink-0 flex items-center justify-between gap-2 border-b border-subtle px-3 py-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="truncate font-mono text-[11.5px] text-secondary" title={selectedFile}>
                {selectedFile}
              </span>
              {preview?.ok && (
                <span className="shrink-0 text-[10.5px] text-tertiary">
                  {formatBytes(preview.size)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              {onMentionFile && (
                <button
                  type="button"
                  onClick={() => onMentionFile(selectedFile)}
                  title="引用到对话 (@file)"
                  className="inline-grid size-6 place-items-center rounded-md text-accent hover:bg-accent-tint cursor-pointer"
                >
                  <AtSign className="size-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(selectedFile)
                  toast.success('已复制相对路径')
                }}
                title="复制路径"
                className="inline-grid size-6 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
              >
                <Copy className="size-3" />
              </button>
              {preview?.absolutePath && onOpenFile && (
                <button
                  type="button"
                  onClick={() => onOpenFile(preview.absolutePath!)}
                  title="在外部编辑器打开"
                  className="inline-grid size-6 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
                >
                  <ExternalLink className="size-3" />
                </button>
              )}
            </div>
          </div>
        )}

        <div
          ref={codeWrapRef}
          onMouseUp={handleCodeMouseUp}
          className="flex-1 min-h-0 overflow-auto select-text"
        >
          {!selectedFile ? (
            <div className="flex h-full flex-col items-center justify-center gap-1.5 px-6 text-center text-xs text-tertiary">
              <Code2 className="size-5 opacity-40" />
              <p>点击上方任意文件预览代码</p>
              <p className="text-[11px] opacity-80">划选代码片段即可一键让 Shiori 解释或重构</p>
            </div>
          ) : loadingPreview ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-tertiary">
              <Spinner className="size-3.5" />
              <span>正在加载文件…</span>
            </div>
          ) : preview?.error ? (
            <div className="p-4 text-xs text-destructive">{preview.error}</div>
          ) : preview?.isBinary ? (
            <div className="flex h-full items-center justify-center text-xs text-tertiary">
              二进制文件不支持文本预览
            </div>
          ) : preview?.tooLarge ? (
            <div className="flex h-full items-center justify-center text-xs text-tertiary">
              文件超过 512 KB，请使用外部编辑器查看
            </div>
          ) : preview?.ok ? (
            <ShikiCodeViewer
              code={preview.content}
              language={preview.language}
              filePath={preview.relativePath}
              className="min-h-full"
            />
          ) : null}
        </div>

        {/* Floating Selection Action Bar ("Ask Shiori about selected code") */}
        {selectedSnippet && onSendPrompt && (
          <div className="shrink-0 border-t border-accent/30 bg-accent-tint/40 px-3 py-2 flex items-center justify-between gap-2">
            <span className="text-[11px] text-accent font-medium truncate">
              已选中 {selectedSnippet.split('\n').length} 行代码
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => handleAskSnippet('explain')}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-accent/30 bg-surface-paper px-2 text-[11px] font-medium text-foreground hover:bg-accent-tint cursor-pointer"
              >
                <Sparkles className="size-3 text-accent" />
                <span>解释</span>
              </button>
              <button
                type="button"
                onClick={() => handleAskSnippet('refactor')}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-semibold text-accent-foreground hover:opacity-90 cursor-pointer"
              >
                <Wrench className="size-3" />
                <span>让 Shiori 重构</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
