/**
 * RewindDialog — Checkpoint & Rewind timeline modal for Shiori.
 *
 * Displays automatic pre-turn checkpoints, manual snapshots, and automatic pre-rewind safety backups.
 * Previews exact working-tree file diffs and chat message count before applying:
 *   - code_and_chat (restore files + truncate chat + prefill original prompt)
 *   - code_only     (restore files only)
 *   - chat_only     (truncate chat + prefill original prompt)
 */

import * as React from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  BookmarkPlus,
  CheckCircle2,
  Clock,
  FileCode2,
  GitBranch,
  History,
  MessageSquareOff,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react'
import { Spinner } from '@craft-agent/ui'
import type {
  CheckpointChangedFile,
  RewindMode,
  RewindPreviewResult,
  RewindResult,
  SessionCheckpoint,
} from '@craft-agent/shared/protocol'
import { cn } from '@/lib/utils'

export interface RewindDialogProps {
  open: boolean
  sessionId: string
  /** Optional user message ID to pre-select its matching pre-turn checkpoint */
  initialMessageId?: string
  /** Whether the agent is currently streaming/processing (disables destructive rewind) */
  isProcessing?: boolean
  onClose: () => void
  onRewindComplete: (result: RewindResult) => void
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 10) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr} 小时前`
  return new Date(ts).toLocaleString()
}

function actionBadge(action: CheckpointChangedFile['action']): { label: string; className: string } {
  switch (action) {
    case 'added':
      return {
        label: '恢复',
        className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
      }
    case 'deleted':
      return {
        label: '移除',
        className: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
      }
    default:
      return {
        label: '还原',
        className: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25',
      }
  }
}

export function RewindDialog({
  open,
  sessionId,
  initialMessageId,
  isProcessing = false,
  onClose,
  onRewindComplete,
}: RewindDialogProps) {
  const { t } = useTranslation()
  const [checkpoints, setCheckpoints] = React.useState<SessionCheckpoint[]>([])
  const [loadingList, setLoadingList] = React.useState(false)
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [preview, setPreview] = React.useState<RewindPreviewResult | null>(null)
  const [loadingPreview, setLoadingPreview] = React.useState(false)
  const [executingMode, setExecutingMode] = React.useState<RewindMode | null>(null)
  const [creatingManual, setCreatingManual] = React.useState(false)
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null)

  const fetchCheckpoints = React.useCallback(async (preferredMsgId?: string) => {
    setLoadingList(true)
    setErrorMsg(null)
    try {
      const list = await window.electronAPI.listCheckpoints(sessionId)
      setCheckpoints(list)
      setSelectedId((prev) => {
        if (preferredMsgId) {
          const matched = list.find((c) => c.messageId === preferredMsgId)
          if (matched) return matched.id
        }
        if (prev && list.some((c) => c.id === prev)) return prev
        return list[0]?.id ?? null
      })
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载快照列表失败')
    } finally {
      setLoadingList(false)
    }
  }, [sessionId])

  React.useEffect(() => {
    if (!open) return
    void fetchCheckpoints(initialMessageId)
  }, [open, initialMessageId, fetchCheckpoints])

  // Close on Escape
  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !executingMode) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, executingMode, onClose])

  // Load preview when selection changes
  React.useEffect(() => {
    if (!open || !selectedId) {
      setPreview(null)
      return
    }
    let cancelled = false
    setLoadingPreview(true)
    setErrorMsg(null)
    window.electronAPI
      .previewRewind(sessionId, selectedId)
      .then((res) => {
        if (!cancelled) setPreview(res)
      })
      .catch((err) => {
        if (!cancelled) {
          setPreview(null)
          setErrorMsg(err instanceof Error ? err.message : '计算回滚预览失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, sessionId, selectedId])

  const handleCreateManual = async () => {
    setCreatingManual(true)
    setErrorMsg(null)
    try {
      const created = await window.electronAPI.createManualCheckpoint(sessionId)
      await fetchCheckpoints()
      setSelectedId(created.id)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '创建手动快照失败')
    } finally {
      setCreatingManual(false)
    }
  }

  const handleExecuteRewind = async (mode: RewindMode) => {
    if (!selectedId || executingMode || isProcessing) return
    setExecutingMode(mode)
    setErrorMsg(null)
    try {
      const res = await window.electronAPI.rewindToCheckpoint(sessionId, selectedId, mode)
      if (!res.ok) {
        setErrorMsg(res.error || '回滚失败')
        return
      }
      onRewindComplete(res)
      onClose()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '执行回滚失败')
    } finally {
      setExecutingMode(null)
    }
  }

  if (!open) return null

  const canCode = Boolean(preview?.canRewindCode) && !isProcessing && !executingMode
  const canChat = Boolean(preview?.canRewindChat) && !isProcessing && !executingMode
  const canBoth = canCode && canChat

  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-scrim backdrop-blur-[3px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('checkpoint.dialogTitle', { defaultValue: 'Checkpoint & Rewind 时间线' })}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !executingMode) onClose()
      }}
    >
      <div className="flex h-[min(78vh,640px)] w-[min(92vw,860px)] flex-col overflow-hidden rounded-xl border border-default bg-floating shadow-elev-3">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-subtle px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className="grid size-7 place-items-center rounded-lg bg-accent-tint text-accent shrink-0">
              <History className="size-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground truncate">
                {t('checkpoint.dialogTitle', { defaultValue: 'Checkpoint & Rewind 时间线' })}
              </h2>
              <p className="text-[11.5px] text-tertiary truncate">
                {t('checkpoint.dialogSubtitle', {
                  defaultValue: '每轮自动捕获非侵入式代码快照；回滚代码前自动创建安全备份，随时可撤回',
                })}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCreateManual}
              disabled={creatingManual || Boolean(executingMode)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-subtle bg-raised px-2.5 text-[12px] font-medium text-foreground hover:bg-fill-hover disabled:opacity-50 transition-colors cursor-pointer"
            >
              {creatingManual ? <Spinner className="size-3" /> : <BookmarkPlus className="size-3.5 text-accent" />}
              <span>{t('checkpoint.saveSnapshot', { defaultValue: '手动存快照' })}</span>
            </button>
            <button
              type="button"
              onClick={() => void fetchCheckpoints()}
              disabled={loadingList}
              aria-label={t('common.refresh', { defaultValue: '刷新' })}
              className="inline-grid size-7 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
            >
              <RefreshCw className={cn('size-3.5', loadingList && 'animate-spin')} />
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={Boolean(executingMode)}
              aria-label={t('common.close', { defaultValue: '关闭' })}
              className="inline-grid size-7 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Body: Left timeline + Right impact preview */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Left column: Checkpoint list */}
          <div className="w-[300px] shrink-0 border-r border-subtle bg-sunken/40 flex flex-col min-h-0">
            <div className="px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-tertiary border-b border-subtle/60">
              {t('checkpoint.snapshotsCount', {
                count: checkpoints.length,
                defaultValue: `历史快照 (${checkpoints.length})`,
              })}
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {loadingList && checkpoints.length === 0 ? (
                <div className="flex items-center justify-center py-10 text-xs text-tertiary gap-2">
                  <Spinner className="size-3.5" />
                  <span>加载时间线…</span>
                </div>
              ) : checkpoints.length === 0 ? (
                <div className="px-3 py-10 text-center text-xs text-tertiary space-y-1.5">
                  <History className="size-6 mx-auto opacity-40" />
                  <p>当前会话还没有快照记录</p>
                  <p className="text-[11px] opacity-80">发送消息开启新轮次时会自动捕获，或点击右上角手动存快照。</p>
                </div>
              ) : (
                checkpoints.map((cp) => {
                  const active = cp.id === selectedId
                  return (
                    <button
                      key={cp.id}
                      type="button"
                      onClick={() => setSelectedId(cp.id)}
                      className={cn(
                        'w-full rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer',
                        active
                          ? 'border-accent/50 bg-accent-tint/70 text-foreground'
                          : 'border-transparent hover:border-subtle hover:bg-fill-hover/60 text-foreground',
                      )}
                    >
                      <div className="flex items-center justify-between gap-1.5 mb-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {cp.isBackup ? (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                              <ShieldCheck className="size-3" />
                              安全备份
                            </span>
                          ) : cp.isManual ? (
                            <span className="inline-flex items-center gap-1 rounded bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                              <Sparkles className="size-3" />
                              手动快照
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded bg-black/[0.06] dark:bg-white/[0.09] px-1.5 py-0.5 text-[10px] font-mono font-semibold text-foreground/80">
                              Turn {cp.turnIndex}
                            </span>
                          )}
                          {cp.treeHash && (
                            <span className="text-[10px] font-mono text-tertiary truncate">
                              {cp.treeHash.slice(0, 7)}
                            </span>
                          )}
                        </div>
                        <span className="text-[10.5px] text-tertiary shrink-0 flex items-center gap-0.5">
                          <Clock className="size-2.5" />
                          {formatRelativeTime(cp.createdAt)}
                        </span>
                      </div>
                      <p className="text-[12px] leading-snug line-clamp-2 text-foreground/90">
                        {cp.label}
                      </p>
                      {cp.branch && (
                        <div className="mt-1 flex items-center gap-1 text-[10.5px] text-tertiary">
                          <GitBranch className="size-2.5 shrink-0" />
                          <span className="truncate font-mono">{cp.branch}</span>
                        </div>
                      )}
                    </button>
                  )
                })
              )}
            </div>
          </div>

          {/* Right column: Impact preview & actions */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {isProcessing && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                  Agent 正在运行中，请先停止当前轮次后再执行回滚。
                </div>
              )}

              {errorMsg && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {errorMsg}
                </div>
              )}

              {!selectedId ? (
                <div className="flex h-full items-center justify-center text-xs text-tertiary">
                  从左侧选择一个快照以预览回滚影响
                </div>
              ) : loadingPreview ? (
                <div className="flex items-center justify-center py-16 text-xs text-tertiary gap-2">
                  <Spinner className="size-4" />
                  <span>正在计算工作区文件差异…</span>
                </div>
              ) : preview ? (
                <>
                  {/* Snapshot summary card */}
                  <div className="rounded-lg border border-subtle bg-raised p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        {preview.checkpoint.isBackup
                          ? '安全备份快照'
                          : preview.checkpoint.isManual
                            ? '手动保存快照'
                            : `回滚到 Turn ${preview.checkpoint.turnIndex} 发起之前`}
                      </span>
                      <span className="text-[11px] text-tertiary">
                        {new Date(preview.checkpoint.createdAt).toLocaleString()}
                      </span>
                    </div>
                    {preview.checkpoint.promptText && (
                      <div className="rounded-md bg-sunken/70 px-2.5 py-2 text-[12px] text-foreground/85 whitespace-pre-wrap max-h-24 overflow-y-auto">
                        {preview.checkpoint.promptText}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-tertiary pt-0.5">
                      <span className="inline-flex items-center gap-1">
                        <FileCode2 className="size-3.5 text-accent" />
                        代码改动：{preview.canRewindCode ? `${preview.files.length} 个文件` : '不可用'}
                      </span>
                      {preview.canRewindCode && preview.files.length > 0 && (
                        <span className="font-mono text-[11px] tabular-nums">
                          <span className="text-emerald-600 dark:text-emerald-400">+{preview.totalAdditions}</span>
                          {' / '}
                          <span className="text-rose-600 dark:text-rose-400">-{preview.totalDeletions}</span>
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        <MessageSquareOff className="size-3.5 text-accent" />
                        对话撤回：{preview.canRewindChat ? `${preview.messagesToRemove} 条消息` : '不适用'}
                      </span>
                    </div>
                  </div>

                  {preview.note && (
                    <div className="rounded-lg border border-subtle bg-sunken/60 px-3 py-2 text-[11.5px] text-tertiary">
                      {preview.note}
                    </div>
                  )}

                  {/* File diff impact list */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-tertiary">
                      受影响的工作区文件
                    </div>
                    {!preview.canRewindCode ? (
                      <p className="text-xs text-tertiary py-3">当前快照不包含 Git 代码树。</p>
                    ) : preview.files.length === 0 ? (
                      <div className="flex items-center gap-2 rounded-lg border border-subtle bg-raised px-3 py-3 text-xs text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="size-4 shrink-0" />
                        <span>当前工作区文件内容与该快照完全一致，无需修改文件。</span>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-subtle bg-raised divide-y divide-subtle/60 max-h-[260px] overflow-y-auto">
                        {preview.files.map((file) => {
                          const badge = actionBadge(file.action)
                          return (
                            <div
                              key={file.path}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={cn(
                                    'shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium',
                                    badge.className,
                                  )}
                                >
                                  {badge.label}
                                </span>
                                <span className="truncate font-mono text-[11.5px] text-foreground" title={file.path}>
                                  {file.path}
                                </span>
                              </div>
                              <div className="shrink-0 font-mono text-[11px] tabular-nums">
                                {file.isBinary ? (
                                  <span className="text-tertiary">binary</span>
                                ) : (
                                  <>
                                    {file.additions > 0 && (
                                      <span className="text-emerald-600 dark:text-emerald-400 mr-1">
                                        +{file.additions}
                                      </span>
                                    )}
                                    {file.deletions > 0 && (
                                      <span className="text-rose-600 dark:text-rose-400">
                                        -{file.deletions}
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>

            {/* Action footer */}
            <div className="shrink-0 border-t border-subtle bg-sunken/30 px-4 py-3 flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[11px] text-tertiary">
                提示：回滚对话会自动把该轮原指令回填到输入框
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!canChat}
                  onClick={() => void handleExecuteRewind('chat_only')}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-subtle bg-raised px-3 text-xs font-medium text-foreground hover:bg-fill-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {executingMode === 'chat_only' && <Spinner className="size-3" />}
                  <span>仅回滚对话</span>
                </button>
                <button
                  type="button"
                  disabled={!canCode}
                  onClick={() => void handleExecuteRewind('code_only')}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-subtle bg-raised px-3 text-xs font-medium text-foreground hover:bg-fill-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {executingMode === 'code_only' && <Spinner className="size-3" />}
                  <span>仅回滚代码</span>
                </button>
                <button
                  type="button"
                  disabled={!canBoth}
                  onClick={() => void handleExecuteRewind('code_and_chat')}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent-solid px-3.5 text-xs font-semibold text-on-accent hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity cursor-pointer"
                >
                  {executingMode === 'code_and_chat' ? (
                    <Spinner className="size-3" />
                  ) : (
                    <RotateCcw className="size-3.5" />
                  )}
                  <span>代码 + 对话同时回滚</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
