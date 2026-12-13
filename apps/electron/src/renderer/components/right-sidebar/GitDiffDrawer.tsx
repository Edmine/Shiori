/**
 * GitDiffDrawer — Interactive Git Diff & Code Review Workbench for Shiori's right drawer.
 *
 * Features (inspired by Codex App):
 * - Real-time branch, changed files with Staged/Unstaged state & +/- stats
 * - One-click file-level & bulk Stage / Unstage / Discard (2-click safety confirm)
 * - Inline line/file Review Comments queue → batch-send to Shiori for surgical fixes
 * - One-click AI Code Review on the current working-tree diff
 * - Built-in Commit composer (commit staged or all changes, or ask Shiori to craft a commit)
 */

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import {
  AtSign,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  ExternalLink,
  FileCode2,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  MessageSquarePlus,
  Minus,
  Plus,
  RefreshCw,
  Rows2,
  Search,
  Send,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { Spinner } from '@craft-agent/ui'
import { toast } from 'sonner'
import type {
  GitChangedFile,
  GitFileDiffPayload,
  GitStatusSummary,
} from '@craft-agent/shared/protocol'
import { ShikiDiffViewer } from '@/components/shiki/ShikiDiffViewer'
import { filterGitChangedFiles } from '@/components/app-shell/command-palette-helpers'
import { cn } from '@/lib/utils'

export interface DiffReviewComment {
  id: string
  filePath: string
  lineRef?: string
  body: string
  createdAt: number
}

export interface GitDiffDrawerProps {
  /** Effective directory inspected for git status */
  dirPath?: string
  /** Latest git status snapshot from ChatPage */
  gitStatus: GitStatusSummary | null
  /** True while refreshing git status */
  isLoading: boolean
  /** Manually re-fetch git status and active file diff */
  onRefresh: () => void
  /** Open a file in the configured editor / viewer */
  onOpenFile?: (absolutePath: string) => void
  /** Reference a changed file (`@path`) directly in the active chat composer */
  onMentionFile?: (relativePath: string) => void
  /** Directly send a structured review / fix / commit prompt into the active chat session */
  onSendPrompt?: (prompt: string) => void
}

function statusBadgeStyle(code: string): string {
  switch (code) {
    case 'A':
    case '?':
      return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
    case 'D':
      return 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25'
    case 'R':
    case 'C':
      return 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25'
    case 'U':
      return 'bg-orange-500/12 text-orange-700 dark:text-orange-300 border-orange-500/25'
    default:
      return 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25'
  }
}

function splitFilePath(relPath: string): { fileName: string; parentDir: string } {
  const idx = relPath.lastIndexOf('/')
  if (idx === -1) return { fileName: relPath, parentDir: '' }
  return {
    fileName: relPath.slice(idx + 1),
    parentDir: relPath.slice(0, idx),
  }
}

function joinRepoPath(repoRoot: string, relPath: string): string {
  const isWindows = /^[a-zA-Z]:/.test(repoRoot) || repoRoot.includes('\\')
  const cleanRoot = repoRoot.replace(/[\\/]+$/, '')
  const cleanRel = relPath.replace(/^[\\/]+/, '')
  return isWindows
    ? `${cleanRoot}\\${cleanRel.replace(/\//g, '\\')}`
    : `${cleanRoot}/${cleanRel}`
}

function buildReviewCommentsPrompt(comments: DiffReviewComment[], branch: string | null): string {
  const grouped = new Map<string, DiffReviewComment[]>()
  for (const comment of comments) {
    const list = grouped.get(comment.filePath) ?? []
    list.push(comment)
    grouped.set(comment.filePath, list)
  }

  const lines: string[] = [
    `请根据以下我在 Git Diff 审查台添加的 ${comments.length} 条批注，逐项修改对应代码${branch ? `（分支 \`${branch}\`）` : ''}：`,
    '',
  ]

  for (const [filePath, list] of grouped.entries()) {
    lines.push(`### \`${filePath}\``)
    for (const item of list) {
      const loc = item.lineRef?.trim() ? `[行 ${item.lineRef.trim()}] ` : ''
      lines.push(`- ${loc}${item.body.trim()}`)
    }
    lines.push('')
  }

  lines.push('修改完成后请简要说明每条批注的改动点，并确认没有引入类型或语法错误。')
  return lines.join('\n')
}

export function GitDiffDrawer({
  dirPath,
  gitStatus,
  isLoading,
  onRefresh,
  onOpenFile,
  onMentionFile,
  onSendPrompt,
}: GitDiffDrawerProps) {
  const { t } = useTranslation()
  const [selectedPath, setSelectedPath] = React.useState<string | null>(null)
  const [diffStyle, setDiffStyle] = React.useState<'unified' | 'split'>('unified')
  const [diffPayload, setDiffPayload] = React.useState<GitFileDiffPayload | null>(null)
  const [diffLoading, setDiffLoading] = React.useState(false)
  const [diffNonce, setDiffNonce] = React.useState(0)
  const [fileQuery, setFileQuery] = React.useState('')
  const [copiedPath, setCopiedPath] = React.useState<string | null>(null)

  // Git action states
  const [busyPath, setBusyPath] = React.useState<string | null>(null)
  const [confirmDiscardPath, setConfirmDiscardPath] = React.useState<string | null>(null)

  // Inline review comments state
  const [comments, setComments] = React.useState<DiffReviewComment[]>([])
  const [commentComposerOpen, setCommentComposerOpen] = React.useState(false)
  const [commentLineRef, setCommentLineRef] = React.useState('')
  const [commentBody, setCommentBody] = React.useState('')
  const [queueExpanded, setQueueExpanded] = React.useState(false)

  // Commit panel state
  const [commitOpen, setCommitOpen] = React.useState(false)
  const [commitMessage, setCommitMessage] = React.useState('')
  const [commitStageAll, setCommitStageAll] = React.useState(true)
  const [committing, setCommitting] = React.useState(false)

  const files = gitStatus?.files ?? []
  const stagedCount = React.useMemo(() => files.filter((f) => f.staged).length, [files])
  const unstagedCount = React.useMemo(() => files.filter((f) => f.unstaged).length, [files])
  const effectiveRoot = gitStatus?.repoRoot ?? dirPath

  const filteredFiles = React.useMemo(
    () => filterGitChangedFiles(files, fileQuery),
    [files, fileQuery],
  )

  React.useEffect(() => {
    setFileQuery('')
    setConfirmDiscardPath(null)
  }, [gitStatus?.repoRoot, dirPath])

  // Clear discard confirmation after 4 seconds
  React.useEffect(() => {
    if (!confirmDiscardPath) return
    const timer = window.setTimeout(() => setConfirmDiscardPath(null), 4000)
    return () => window.clearTimeout(timer)
  }, [confirmDiscardPath])

  // Keep selectedPath valid as files appear/disappear
  React.useEffect(() => {
    if (filteredFiles.length === 0) {
      setSelectedPath(null)
      setDiffPayload(null)
      return
    }
    setSelectedPath((prev) => {
      if (prev && filteredFiles.some((file) => file.path === prev)) return prev
      return (filteredFiles.find((file) => !file.isBinary) ?? filteredFiles[0]).path
    })
  }, [filteredFiles])

  const selectedFile: GitChangedFile | null = React.useMemo(
    () => (selectedPath ? filteredFiles.find((file) => file.path === selectedPath) ?? null : null),
    [filteredFiles, selectedPath],
  )

  const selectedFileComments = React.useMemo(
    () => (selectedFile ? comments.filter((c) => c.filePath === selectedFile.path) : []),
    [comments, selectedFile],
  )

  const selectedIndex = React.useMemo(
    () => (selectedFile ? filteredFiles.findIndex((file) => file.path === selectedFile.path) : -1),
    [filteredFiles, selectedFile],
  )

  const handleStepFile = React.useCallback(
    (delta: -1 | 1) => {
      if (filteredFiles.length <= 1 || selectedIndex === -1) return
      const nextIndex = (selectedIndex + delta + filteredFiles.length) % filteredFiles.length
      setSelectedPath(filteredFiles[nextIndex].path)
    },
    [filteredFiles, selectedIndex],
  )

  const handleCopyRelativePath = React.useCallback((relativePath: string) => {
    void navigator.clipboard?.writeText(relativePath)
    setCopiedPath(relativePath)
    window.setTimeout(() => {
      setCopiedPath((current) => (current === relativePath ? null : current))
    }, 1400)
  }, [])

  // Load file diff whenever selection, repo, or refresh nonce changes
  React.useEffect(() => {
    if (!effectiveRoot || !selectedFile) {
      setDiffPayload(null)
      return
    }

    let cancelled = false
    setDiffLoading(true)
    window.electronAPI
      .getGitFileDiff(effectiveRoot, selectedFile.path, {
        oldPath: selectedFile.oldPath,
        status: selectedFile.status,
      })
      .then((payload) => {
        if (!cancelled) setDiffPayload(payload)
      })
      .catch((err) => {
        if (!cancelled) {
          setDiffPayload({
            filePath: selectedFile.path,
            status: selectedFile.status,
            original: '',
            modified: '',
            isBinary: false,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [effectiveRoot, selectedFile?.path, selectedFile?.oldPath, selectedFile?.status, diffNonce])

  const handleRefreshAll = React.useCallback(() => {
    onRefresh()
    setDiffNonce((n) => n + 1)
  }, [onRefresh])

  // Stage / Unstage / Discard handlers
  const handleStage = React.useCallback(
    async (paths: string[] | 'all') => {
      if (!effectiveRoot) return
      const key = paths === 'all' ? '__all__' : paths[0] ?? '__all__'
      setBusyPath(key)
      try {
        const res = await window.electronAPI.stageGitFiles(effectiveRoot, paths)
        if (!res.ok) {
          toast.error('暂存失败', { description: res.error })
        } else {
          handleRefreshAll()
        }
      } catch (err) {
        toast.error('暂存失败', { description: err instanceof Error ? err.message : String(err) })
      } finally {
        setBusyPath(null)
      }
    },
    [effectiveRoot, handleRefreshAll],
  )

  const handleUnstage = React.useCallback(
    async (paths: string[] | 'all') => {
      if (!effectiveRoot) return
      const key = paths === 'all' ? '__all__' : paths[0] ?? '__all__'
      setBusyPath(key)
      try {
        const res = await window.electronAPI.unstageGitFiles(effectiveRoot, paths)
        if (!res.ok) {
          toast.error('取消暂存失败', { description: res.error })
        } else {
          handleRefreshAll()
        }
      } catch (err) {
        toast.error('取消暂存失败', { description: err instanceof Error ? err.message : String(err) })
      } finally {
        setBusyPath(null)
      }
    },
    [effectiveRoot, handleRefreshAll],
  )

  const handleDiscard = React.useCallback(
    async (file: GitChangedFile) => {
      if (!effectiveRoot) return
      if (confirmDiscardPath !== file.path) {
        setConfirmDiscardPath(file.path)
        return
      }
      setConfirmDiscardPath(null)
      setBusyPath(file.path)
      try {
        const res = await window.electronAPI.discardGitFile(effectiveRoot, file.path, file.status)
        if (!res.ok) {
          toast.error('放弃改动失败', { description: res.error })
        } else {
          toast.success('已放弃文件改动', { description: file.path })
          handleRefreshAll()
        }
      } catch (err) {
        toast.error('放弃改动失败', { description: err instanceof Error ? err.message : String(err) })
      } finally {
        setBusyPath(null)
      }
    },
    [effectiveRoot, confirmDiscardPath, handleRefreshAll],
  )

  // Review comments handlers
  const handleAddComment = React.useCallback(() => {
    if (!selectedFile || !commentBody.trim()) return
    const next: DiffReviewComment = {
      id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      filePath: selectedFile.path,
      lineRef: commentLineRef.trim() || undefined,
      body: commentBody.trim(),
      createdAt: Date.now(),
    }
    setComments((prev) => [...prev, next])
    setCommentLineRef('')
    setCommentBody('')
    setCommentComposerOpen(false)
  }, [selectedFile, commentLineRef, commentBody])

  const handleRemoveComment = React.useCallback((id: string) => {
    setComments((prev) => prev.filter((c) => c.id !== id))
  }, [])

  const handleSendAllComments = React.useCallback(() => {
    if (!onSendPrompt || comments.length === 0) return
    const prompt = buildReviewCommentsPrompt(comments, gitStatus?.branch ?? null)
    onSendPrompt(prompt)
    setComments([])
    setQueueExpanded(false)
    toast.success(`已发送 ${comments.length} 条审阅批注给 Shiori`)
  }, [onSendPrompt, comments, gitStatus?.branch])

  const handleTriggerAiReview = React.useCallback(() => {
    if (!onSendPrompt || files.length === 0) return
    const fileList = files
      .slice(0, 30)
      .map((f) => `- \`${f.path}\` (${f.code}, +${f.additions}/-${f.deletions})`)
      .join('\n')
    const prompt = [
      `请对当前 Git 工作区改动执行一次严格的 Code Review（分支 \`${gitStatus?.branch ?? 'HEAD'}\`，共 ${files.length} 个变更文件）：`,
      '',
      fileList,
      '',
      '请先运行 `git diff` 审阅真实改动，然后按以下优先级给出精炼、可执行的审查结论（标注精确文件路径和行号）：',
      '1. **严重缺陷 / Bug / 回归风险**',
      '2. **边界条件 / 并发 / 安全隐患**',
      '3. **性能与架构可维护性建议**',
      '如果存在明确问题，请直接给出修复方案并询问我是否应用。',
    ].join('\n')
    onSendPrompt(prompt)
  }, [onSendPrompt, files, gitStatus?.branch])

  // Commit handlers
  const handleCommit = React.useCallback(async () => {
    if (!effectiveRoot || !commitMessage.trim() || committing) return
    setCommitting(true)
    try {
      const shouldStageAll = commitStageAll || stagedCount === 0
      const res = await window.electronAPI.commitGitChanges(effectiveRoot, commitMessage.trim(), shouldStageAll)
      if (!res.ok) {
        toast.error('提交失败', { description: res.error })
      } else {
        toast.success(`提交成功 ${res.commitHash ? `(${res.commitHash})` : ''}`, {
          description: res.summary || commitMessage.trim().split('\n')[0],
        })
        setCommitMessage('')
        setCommitOpen(false)
        handleRefreshAll()
      }
    } catch (err) {
      toast.error('提交失败', { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setCommitting(false)
    }
  }, [effectiveRoot, commitMessage, committing, commitStageAll, stagedCount, handleRefreshAll])

  const handleAiCommit = React.useCallback(() => {
    if (!onSendPrompt) return
    onSendPrompt(
      '请检查当前 `git status` 和 `git diff`，用清晰规范的 Conventional Commits 风格写一条简明准确的提交信息，并将当前改动提交到本地仓库（不要 push）。',
    )
    setCommitOpen(false)
  }, [onSendPrompt])

  if (!dirPath || !gitStatus?.isRepo) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2.5 px-6 text-center">
        <div className="size-10 rounded-xl border border-subtle bg-surface-paper flex items-center justify-center text-tertiary">
          <GitBranch className="size-4.5" />
        </div>
        <div className="space-y-1">
          <p className="text-label font-medium text-foreground">
            {t('gitDiff.notARepoTitle', { defaultValue: '当前目录不是 Git 仓库' })}
          </p>
          <p className="text-caption text-tertiary leading-relaxed">
            {t('gitDiff.notARepoHint', {
              defaultValue: '在输入框底部「选择目录」中选择一个 Git 项目目录后，即可在此实时查看代码改动。',
            })}
          </p>
        </div>
      </div>
    )
  }

  const selectedAbsolutePath =
    selectedFile && gitStatus.repoRoot ? joinRepoPath(gitStatus.repoRoot, selectedFile.path) : null

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Branch + Aggregate Stats + Workbench Actions Bar */}
      <div className="shrink-0 flex items-center justify-between gap-1.5 border-b border-subtle px-3 py-2 bg-surface-paper/60">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            title={gitStatus.repoRoot ?? dirPath}
            className="inline-flex items-center gap-1 rounded-md bg-black/[0.045] dark:bg-white/[0.07] px-1.5 py-0.5 text-[11.5px] font-medium text-foreground max-w-[125px]"
          >
            <GitBranch className="size-3 shrink-0 text-accent" aria-hidden="true" />
            <span className="truncate">{gitStatus.branch ?? 'HEAD'}</span>
          </span>
          {files.length > 0 && (
            <div className="flex items-center gap-1 text-[11px] tabular-nums shrink-0">
              <span className="text-tertiary">{files.length}</span>
              {gitStatus.totalAdditions > 0 && (
                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                  +{gitStatus.totalAdditions}
                </span>
              )}
              {gitStatus.totalDeletions > 0 && (
                <span className="font-medium text-rose-600 dark:text-rose-400">
                  -{gitStatus.totalDeletions}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {files.length > 0 && onSendPrompt && (
            <button
              type="button"
              onClick={handleTriggerAiReview}
              title={t('gitDiff.aiReviewTooltip', { defaultValue: '让 Shiori 审查当前全部 Diff' })}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-accent/30 bg-accent-tint/70 px-2 text-[11px] font-medium text-accent hover:bg-accent-tint transition-colors cursor-pointer"
            >
              <Sparkles className="size-3" />
              <span>AI 审查</span>
            </button>
          )}
          {files.length > 0 && (
            <button
              type="button"
              onClick={() => setCommitOpen((v) => !v)}
              aria-pressed={commitOpen}
              title={t('gitDiff.commitPanel', { defaultValue: '提交改动 (Commit)' })}
              className={cn(
                'inline-grid place-items-center size-6 rounded-md transition-colors cursor-pointer',
                commitOpen
                  ? 'bg-accent-tint text-accent'
                  : 'text-tertiary hover:bg-fill-hover hover:text-foreground',
              )}
            >
              <GitCommitHorizontal className="size-3.5" />
            </button>
          )}
          {files.length > 0 && (
            <div
              role="group"
              aria-label={t('gitDiff.viewMode', { defaultValue: 'Diff 视图模式' })}
              className="inline-flex items-center rounded-md border border-subtle bg-surface-paper p-0.5"
            >
              <button
                type="button"
                onClick={() => setDiffStyle('unified')}
                title={t('gitDiff.unifiedView', { defaultValue: '合并视图' })}
                aria-pressed={diffStyle === 'unified'}
                className={cn(
                  'inline-grid place-items-center size-5 rounded-[4px] transition-colors cursor-pointer',
                  diffStyle === 'unified'
                    ? 'bg-accent-tint text-accent'
                    : 'text-tertiary hover:text-foreground',
                )}
              >
                <Rows2 className="size-3" />
              </button>
              <button
                type="button"
                onClick={() => setDiffStyle('split')}
                title={t('gitDiff.splitView', { defaultValue: '分栏对比' })}
                aria-pressed={diffStyle === 'split'}
                className={cn(
                  'inline-grid place-items-center size-5 rounded-[4px] transition-colors cursor-pointer',
                  diffStyle === 'split'
                    ? 'bg-accent-tint text-accent'
                    : 'text-tertiary hover:text-foreground',
                )}
              >
                <Columns2 className="size-3" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={handleRefreshAll}
            title={t('common.refresh', { defaultValue: '刷新' })}
            aria-label={t('common.refresh', { defaultValue: '刷新' })}
            className="inline-grid place-items-center size-6 rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
          >
            <RefreshCw className={cn('size-3.5', isLoading && 'animate-spin')} />
          </button>
        </div>
      </div>

      {/* Collapsible Commit Composer */}
      {commitOpen && files.length > 0 && (
        <div className="shrink-0 border-b border-subtle bg-surface-sunken/50 px-3 py-2.5 space-y-2">
          <textarea
            rows={2}
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault()
                void handleCommit()
              }
            }}
            placeholder="输入 Commit 提交信息…（Ctrl+Enter 提交）"
            className="w-full resize-none rounded-md border border-subtle bg-surface-paper px-2.5 py-1.5 text-[12px] text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
          />
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-tertiary cursor-pointer select-none">
              <input
                type="checkbox"
                checked={commitStageAll || stagedCount === 0}
                disabled={stagedCount === 0}
                onChange={(e) => setCommitStageAll(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>{stagedCount > 0 ? `自动暂存全部（已暂存 ${stagedCount}）` : '暂存并提交全部文件'}</span>
            </label>
            <div className="flex items-center gap-1.5">
              {onSendPrompt && (
                <button
                  type="button"
                  onClick={handleAiCommit}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-subtle bg-surface-paper px-2 text-[11px] text-foreground hover:bg-fill-hover transition-colors cursor-pointer"
                >
                  <Sparkles className="size-3 text-accent" />
                  <span>AI 生成提交</span>
                </button>
              )}
              <button
                type="button"
                disabled={!commitMessage.trim() || committing}
                onClick={() => void handleCommit()}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-medium text-accent-foreground hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed transition-opacity cursor-pointer"
              >
                {committing ? <Spinner className="size-3" /> : <Check className="size-3" />}
                <span>提交</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {files.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center">
          <CheckCircle2 className="size-6 text-emerald-600/80 dark:text-emerald-400/80" />
          <p className="text-label font-medium text-foreground">
            {t('gitDiff.cleanTreeTitle', { defaultValue: '工作区干净' })}
          </p>
          <p className="text-caption text-tertiary">
            {t('gitDiff.cleanTreeHint', { defaultValue: '当前分支暂无未提交的改动。' })}
          </p>
        </div>
      ) : (
        <>
          {/* Bulk Stage/Unstage + Filter Strip */}
          <div className="shrink-0 flex items-center justify-between gap-2 border-b border-subtle px-2.5 py-1.5 bg-surface-paper/40">
            <div className="flex items-center gap-1.5 text-[11px] text-tertiary">
              <span>已暂存 {stagedCount}</span>
              <span>·</span>
              <span>未暂存 {unstagedCount}</span>
            </div>
            <div className="flex items-center gap-1">
              {unstagedCount > 0 && (
                <button
                  type="button"
                  disabled={busyPath !== null}
                  onClick={() => void handleStage('all')}
                  className="inline-flex h-5 items-center gap-1 rounded border border-subtle bg-surface-paper px-1.5 text-[10.5px] text-foreground hover:bg-fill-hover disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Plus className="size-2.5 text-emerald-600 dark:text-emerald-400" />
                  <span>全部暂存</span>
                </button>
              )}
              {stagedCount > 0 && (
                <button
                  type="button"
                  disabled={busyPath !== null}
                  onClick={() => void handleUnstage('all')}
                  className="inline-flex h-5 items-center gap-1 rounded border border-subtle bg-surface-paper px-1.5 text-[10.5px] text-foreground hover:bg-fill-hover disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Minus className="size-2.5 text-amber-600 dark:text-amber-400" />
                  <span>取消暂存</span>
                </button>
              )}
            </div>
          </div>

          {files.length >= 4 && (
            <div className="shrink-0 border-b border-subtle px-2.5 py-1.5 bg-surface-paper/40">
              <div className="flex h-7 items-center gap-1.5 rounded-md border border-subtle bg-surface-paper px-2 focus-within:border-accent/60">
                <Search className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                <input
                  type="text"
                  value={fileQuery}
                  onChange={(event) => setFileQuery(event.target.value)}
                  placeholder={t('gitDiff.filterPlaceholder', { defaultValue: '筛选变更文件…' })}
                  aria-label={t('gitDiff.filterPlaceholder', { defaultValue: '筛选变更文件…' })}
                  className="h-full w-full min-w-0 bg-transparent text-[12px] text-foreground outline-none placeholder:text-tertiary"
                />
                {fileQuery && (
                  <>
                    <span className="shrink-0 text-[10.5px] font-mono tabular-nums text-tertiary">
                      {filteredFiles.length}/{files.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setFileQuery('')}
                      aria-label={t('common.clear', { defaultValue: '清除' })}
                      className="inline-grid size-4 shrink-0 place-items-center rounded text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
                    >
                      <X className="size-3" />
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Changed File List with inline Stage / Unstage / Discard controls */}
          <div className="shrink-0 max-h-[30%] overflow-y-auto border-b border-subtle py-1">
            {filteredFiles.length === 0 ? (
              <div className="px-3 py-4 text-center text-caption text-tertiary">
                {t('gitDiff.noFilterMatch', { defaultValue: '没有匹配的变更文件' })}
              </div>
            ) : filteredFiles.map((file) => {
              const isSelected = file.path === selectedPath
              const { fileName, parentDir } = splitFilePath(file.path)
              const fileCommentCount = comments.filter((c) => c.filePath === file.path).length
              const isConfirmingDiscard = confirmDiscardPath === file.path
              const isBusy = busyPath === file.path || busyPath === '__all__'

              return (
                <div
                  key={file.path}
                  onClick={() => setSelectedPath(file.path)}
                  title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                  className={cn(
                    'group flex w-full items-center gap-1.5 px-3 py-1.5 text-left transition-colors duration-micro cursor-pointer',
                    isSelected
                      ? 'bg-accent-tint/90 text-foreground'
                      : 'text-foreground/85 hover:bg-fill-hover',
                  )}
                >
                  <span
                    className={cn(
                      'inline-grid place-items-center size-4 shrink-0 rounded-[4px] border text-[10px] font-semibold font-mono',
                      statusBadgeStyle(file.code),
                    )}
                  >
                    {file.code}
                  </span>
                  <div className="flex-1 min-w-0 flex items-baseline gap-1.5">
                    <span className={cn('truncate text-[12px]', isSelected && 'font-medium')}>
                      {fileName}
                    </span>
                    {parentDir && (
                      <span className="truncate text-[10.5px] text-tertiary">
                        {parentDir}
                      </span>
                    )}
                  </div>

                  {/* Staged pill + comment badge */}
                  {fileCommentCount > 0 && (
                    <span className="shrink-0 rounded-full bg-accent/15 px-1.5 py-px text-[10px] font-medium text-accent">
                      {fileCommentCount} 条批注
                    </span>
                  )}
                  {file.staged && (
                    <span className="shrink-0 rounded bg-emerald-500/15 px-1 py-px text-[9.5px] font-medium text-emerald-700 dark:text-emerald-300">
                      S
                    </span>
                  )}

                  {/* Quick Hover Actions (Stage / Unstage / Discard) */}
                  <div
                    className={cn(
                      'shrink-0 flex items-center gap-0.5',
                      isConfirmingDiscard ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
                    )}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {file.unstaged && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleStage([file.path])}
                        title="暂存此文件 (Stage)"
                        className="inline-grid place-items-center size-5 rounded text-emerald-600 dark:text-emerald-400 hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                      >
                        <Plus className="size-3" />
                      </button>
                    )}
                    {file.staged && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUnstage([file.path])}
                        title="取消暂存 (Unstage)"
                        className="inline-grid place-items-center size-5 rounded text-amber-600 dark:text-amber-400 hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                      >
                        <Minus className="size-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDiscard(file)}
                      title={isConfirmingDiscard ? '再次点击确认放弃改动！' : '放弃改动 (Discard)'}
                      className={cn(
                        'inline-flex items-center justify-center rounded transition-colors cursor-pointer',
                        isConfirmingDiscard
                          ? 'h-5 px-1.5 bg-rose-600 text-white text-[10px] font-semibold'
                          : 'size-5 text-tertiary hover:text-rose-600 dark:hover:text-rose-400 hover:bg-black/10 dark:hover:bg-white/10',
                      )}
                    >
                      {isConfirmingDiscard ? '确认放弃' : <Undo2 className="size-3" />}
                    </button>
                  </div>

                  {/* Line stats */}
                  <div className="shrink-0 flex items-center gap-1 text-[10.5px] font-mono tabular-nums">
                    {file.isBinary ? (
                      <span className="text-tertiary">BIN</span>
                    ) : (
                      <>
                        {file.additions > 0 && (
                          <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
                        )}
                        {file.deletions > 0 && (
                          <span className="text-rose-600 dark:text-rose-400">-{file.deletions}</span>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )
            })}
            {gitStatus.truncated && (
              <div className="px-3 py-1.5 text-[11px] text-tertiary">
                {t('gitDiff.truncatedNotice', { defaultValue: '仅展示前 200 个变更文件。' })}
              </div>
            )}
          </div>

          {/* Active File Diff Viewer + Inline Review Comment Composer */}
          <div className="flex-1 min-h-0 flex flex-col bg-surface-paper">
            {selectedFile && (
              <div className="shrink-0 flex items-center justify-between gap-2 border-b border-subtle px-3 py-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <FileCode2 className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                  <span className="truncate font-mono text-[11.5px] text-secondary" title={selectedFile.path}>
                    {selectedFile.path}
                  </span>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  {onSendPrompt && (
                    <button
                      type="button"
                      onClick={() => setCommentComposerOpen((v) => !v)}
                      aria-pressed={commentComposerOpen}
                      title="对此文件/指定行添加审阅批注"
                      className={cn(
                        'inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors cursor-pointer',
                        commentComposerOpen
                          ? 'bg-accent text-accent-foreground'
                          : 'text-accent hover:bg-accent-tint',
                      )}
                    >
                      <MessageSquarePlus className="size-3" />
                      <span>批注</span>
                    </button>
                  )}
                  {filteredFiles.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleStepFile(-1)}
                        title={t('gitDiff.prevFile', { defaultValue: '上一个文件' })}
                        aria-label={t('gitDiff.prevFile', { defaultValue: '上一个文件' })}
                        className="inline-grid place-items-center size-6 rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
                      >
                        <ChevronUp className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStepFile(1)}
                        title={t('gitDiff.nextFile', { defaultValue: '下一个文件' })}
                        aria-label={t('gitDiff.nextFile', { defaultValue: '下一个文件' })}
                        className="inline-grid place-items-center size-6 rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
                      >
                        <ChevronDown className="size-3.5" />
                      </button>
                    </>
                  )}
                  {onMentionFile && (
                    <button
                      type="button"
                      onClick={() => onMentionFile(selectedFile.path)}
                      title={t('gitDiff.mentionInChat', { defaultValue: '引用到对话' })}
                      aria-label={t('gitDiff.mentionInChat', { defaultValue: '引用到对话' })}
                      className="inline-grid place-items-center size-6 rounded-md text-accent hover:bg-accent-tint transition-colors cursor-pointer"
                    >
                      <AtSign className="size-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleCopyRelativePath(selectedFile.path)}
                    title={
                      copiedPath === selectedFile.path
                        ? t('gitDiff.copied', { defaultValue: '已复制路径' })
                        : t('gitDiff.copyPath', { defaultValue: '复制相对路径' })
                    }
                    aria-label={t('gitDiff.copyPath', { defaultValue: '复制相对路径' })}
                    className={cn(
                      'inline-grid place-items-center size-6 rounded-md transition-colors cursor-pointer',
                      copiedPath === selectedFile.path
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-tertiary hover:bg-fill-hover hover:text-foreground',
                    )}
                  >
                    {copiedPath === selectedFile.path ? <Check className="size-3" /> : <Copy className="size-3" />}
                  </button>
                  {selectedAbsolutePath && onOpenFile && selectedFile.status !== 'deleted' && (
                    <button
                      type="button"
                      onClick={() => onOpenFile(selectedAbsolutePath)}
                      title={t('gitDiff.openFile', { defaultValue: '打开文件' })}
                      aria-label={t('gitDiff.openFile', { defaultValue: '打开文件' })}
                      className="inline-grid place-items-center size-6 rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
                    >
                      <ExternalLink className="size-3" />
                    </button>
                  )}
                  {selectedAbsolutePath && (
                    <button
                      type="button"
                      onClick={() => window.electronAPI.showInFolder(selectedAbsolutePath)}
                      title={t('gitDiff.revealInFolder', { defaultValue: '在文件夹中显示' })}
                      aria-label={t('gitDiff.revealInFolder', { defaultValue: '在文件夹中显示' })}
                      className="inline-grid place-items-center size-6 rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
                    >
                      <FolderOpen className="size-3" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Inline Review Comment Composer for selected file */}
            {commentComposerOpen && selectedFile && (
              <div className="shrink-0 border-b border-subtle bg-accent-tint/25 px-3 py-2 space-y-1.5">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={commentLineRef}
                    onChange={(e) => setCommentLineRef(e.target.value)}
                    placeholder="行号（可选，如 42 或 40-55）"
                    className="w-44 rounded-md border border-subtle bg-surface-paper px-2 py-1 text-[11.5px] font-mono text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                  />
                  <span className="text-[11px] text-tertiary truncate">
                    针对 {selectedFile.path}
                  </span>
                </div>
                <textarea
                  rows={2}
                  autoFocus
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault()
                      handleAddComment()
                    } else if (e.key === 'Escape') {
                      setCommentComposerOpen(false)
                    }
                  }}
                  placeholder="写下你的修改意见…（Ctrl+Enter 加入批注队列）"
                  className="w-full resize-none rounded-md border border-subtle bg-surface-paper px-2.5 py-1.5 text-[12px] text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCommentComposerOpen(false)}
                    className="h-6 rounded-md px-2 text-[11px] text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={!commentBody.trim()}
                    onClick={handleAddComment}
                    className="h-6 rounded-md bg-accent px-2.5 text-[11px] font-medium text-accent-foreground hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    加入批注队列
                  </button>
                </div>
              </div>
            )}

            {/* Existing comments on the active file */}
            {selectedFileComments.length > 0 && (
              <div className="shrink-0 border-b border-subtle bg-surface-sunken/40 px-3 py-1.5 space-y-1 max-h-28 overflow-y-auto">
                {selectedFileComments.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-2 rounded-md border border-accent/25 bg-surface-paper px-2 py-1 text-[11.5px]"
                  >
                    <div className="min-w-0">
                      {item.lineRef && (
                        <span className="mr-1.5 rounded bg-accent-tint px-1 py-px font-mono text-[10px] font-semibold text-accent">
                          L{item.lineRef}
                        </span>
                      )}
                      <span className="text-foreground/90 break-words">{item.body}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveComment(item.id)}
                      aria-label="删除批注"
                      className="shrink-0 text-tertiary hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-auto">
              {diffLoading ? (
                <div className="h-full flex items-center justify-center gap-2 text-caption text-tertiary">
                  <Spinner className="text-caption text-accent" />
                  <span>{t('gitDiff.loadingDiff', { defaultValue: '正在加载改动…' })}</span>
                </div>
              ) : diffPayload?.error ? (
                <div className="p-4 text-caption text-destructive">{diffPayload.error}</div>
              ) : diffPayload?.isBinary ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 px-6 text-center text-caption text-tertiary">
                  <p>{t('gitDiff.binaryFileNotice', { defaultValue: '二进制文件不支持文本差异预览。' })}</p>
                </div>
              ) : diffPayload?.tooLarge ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 px-6 text-center text-caption text-tertiary">
                  <p>{t('gitDiff.tooLargeNotice', { defaultValue: '文件超过 512 KB，已跳过内联预览。' })}</p>
                </div>
              ) : diffPayload && selectedFile ? (
                <ShikiDiffViewer
                  original={diffPayload.original}
                  modified={diffPayload.modified}
                  filePath={selectedFile.path}
                  diffStyle={diffStyle}
                  disableFileHeader
                  className="min-h-full"
                />
              ) : null}
            </div>
          </div>
        </>
      )}

      {/* Pending Review Comments Tray (Batch send to Shiori) */}
      {comments.length > 0 && onSendPrompt && (
        <div className="shrink-0 border-t border-accent/30 bg-accent-tint/35 px-3 py-2 space-y-1.5">
          {queueExpanded && (
            <div className="max-h-36 overflow-y-auto space-y-1 pb-1">
              {comments.map((c) => (
                <div
                  key={c.id}
                  className="flex items-start justify-between gap-2 rounded border border-subtle bg-surface-paper px-2 py-1 text-[11px]"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => setSelectedPath(c.filePath)}
                      className="font-mono text-[10.5px] font-medium text-accent hover:underline cursor-pointer"
                    >
                      {c.filePath}{c.lineRef ? `:${c.lineRef}` : ''}
                    </button>
                    <p className="text-foreground/90 break-words">{c.body}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveComment(c.id)}
                    className="shrink-0 text-tertiary hover:text-rose-600 cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setQueueExpanded((v) => !v)}
              className="text-[11.5px] font-medium text-foreground hover:text-accent cursor-pointer"
            >
              待发审阅批注 ({comments.length}) {queueExpanded ? '▾' : '▸'}
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setComments([])}
                className="text-[11px] text-tertiary hover:text-foreground cursor-pointer"
              >
                清空
              </button>
              <button
                type="button"
                onClick={handleSendAllComments}
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[11.5px] font-semibold text-accent-foreground hover:opacity-90 transition-opacity cursor-pointer"
              >
                <Send className="size-3" />
                <span>发给 Shiori 修改</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Repo root footer */}
      {gitStatus.repoRoot && (
        <div className="shrink-0 border-t border-subtle px-3 py-1.5 bg-surface-sunken/40">
          <button
            type="button"
            onClick={() => window.electronAPI.showInFolder(gitStatus.repoRoot!)}
            title={gitStatus.repoRoot}
            className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-caption text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
          >
            <FolderOpen className="size-3 shrink-0" />
            <span className="truncate font-mono">{gitStatus.repoRoot}</span>
          </button>
        </div>
      )}
    </div>
  )
}
