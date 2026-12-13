/**
 * MemoryCenterDialog — Layered Memory Manager for Shiori (Project MEMORY.md + Global User Memory).
 *
 * Lets users inspect, edit, and append durable project learnings (`MEMORY.md`),
 * manage global user preferences & aesthetic taste profile (`preferences.json`),
 * and trigger one-click Auto-Distill from the current conversation.
 */

import * as React from 'react'
import { createPortal } from 'react-dom'
import {
  Brain,
  Check,
  FolderOpen,
  Plus,
  RefreshCw,
  Sparkles,
  User,
  X,
} from 'lucide-react'
import { Spinner } from '@craft-agent/ui'
import { toast } from 'sonner'
import type { MemorySnapshot, UserMemoryProfile } from '@craft-agent/shared/protocol'
import { cn } from '@/lib/utils'

export interface MemoryCenterDialogProps {
  open: boolean
  workspaceId: string
  projectId?: string | null
  onClose: () => void
  /** Trigger an Auto-Distill prompt in the active chat session */
  onAutoDistill?: (prompt: string) => void
}

export function MemoryCenterDialog({
  open,
  workspaceId,
  projectId,
  onClose,
  onAutoDistill,
}: MemoryCenterDialogProps) {
  const [tab, setTab] = React.useState<'project' | 'user'>('project')
  const [snapshot, setSnapshot] = React.useState<MemorySnapshot | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [saving, setSaving] = React.useState(false)

  // Project memory editing state
  const [selectedTargetId, setSelectedTargetId] = React.useState<string>('__workspace__')
  const [projectDraft, setProjectDraft] = React.useState('')
  const [quickHeading, setQuickHeading] = React.useState('')
  const [quickNote, setQuickNote] = React.useState('')

  // User memory editing state
  const [userDraft, setUserDraft] = React.useState<UserMemoryProfile>({
    notes: '',
    tasteAesthetics: '',
    tasteReferences: '',
    tasteAvoid: '',
  })

  const loadSnapshot = React.useCallback(async () => {
    if (!workspaceId) return
    setLoading(true)
    try {
      const data = await window.electronAPI.getMemorySnapshot(workspaceId, projectId)
      setSnapshot(data)
      setUserDraft(data.user)
      setSelectedTargetId((prev) => {
        if (prev && data.targets.some((t) => t.id === prev)) return prev
        return data.activeTargetId
      })
    } catch (err) {
      toast.error('加载记忆库失败', { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setLoading(false)
    }
  }, [workspaceId, projectId])

  React.useEffect(() => {
    if (!open) return
    void loadSnapshot()
  }, [open, loadSnapshot])

  const activeTarget = React.useMemo(
    () => snapshot?.targets.find((t) => t.id === selectedTargetId) ?? snapshot?.targets[0] ?? null,
    [snapshot, selectedTargetId],
  )

  React.useEffect(() => {
    if (activeTarget) {
      setProjectDraft(activeTarget.content)
    }
  }, [activeTarget])

  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, saving, onClose])

  const handleSaveProject = async () => {
    if (!activeTarget || saving) return
    setSaving(true)
    try {
      const res = await window.electronAPI.saveProjectMemory(workspaceId, activeTarget.memoryPath, projectDraft)
      if (!res.ok) {
        toast.error('保存项目记忆失败', { description: res.error })
      } else {
        toast.success('项目记忆已保存')
        await loadSnapshot()
      }
    } finally {
      setSaving(false)
    }
  }

  const handleAppendQuickNote = async () => {
    if (!activeTarget || !quickNote.trim() || saving) return
    setSaving(true)
    try {
      const heading = quickHeading.trim() || `${new Date().toISOString().slice(0, 10)} · 手动记录`
      const res = await window.electronAPI.appendProjectMemory(
        workspaceId,
        activeTarget.slug,
        heading,
        quickNote.trim(),
      )
      if (!res.ok) {
        toast.error('追加记忆失败', { description: res.error })
      } else {
        setQuickHeading('')
        setQuickNote('')
        toast.success('已追加到 MEMORY.md')
        await loadSnapshot()
      }
    } finally {
      setSaving(false)
    }
  }

  const handleSaveUser = async () => {
    if (saving) return
    setSaving(true)
    try {
      await window.electronAPI.saveUserMemory(userDraft)
      toast.success('全局个人记忆与审美偏好已保存')
      await loadSnapshot()
    } catch (err) {
      toast.error('保存失败', { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setSaving(false)
    }
  }

  const handleTriggerDistill = () => {
    if (!onAutoDistill) return
    const prompt = [
      '请回顾我们本次会话的关键工作，提炼 **1–3 条真正值得长期保留的高价值经验**（例如：核心架构约定、棘手踩坑与解法、用户明确表达的工作流/审美偏好）。',
      '- 不要记录一次性临时细节。',
      '- 如果涉及项目规范/坑点，请调用 `project_memory_append`（或在无绑定项目时输出可复制的 Markdown 条目）；',
      '- 如果涉及我的个人长期偏好或审美风格，请询问或调用 `update_user_preferences` 保存。',
    ].join('\n')
    onAutoDistill(prompt)
    onClose()
  }

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-scrim backdrop-blur-[3px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="分层记忆中心"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose()
      }}
    >
      <div className="flex h-[min(80vh,660px)] w-[min(92vw,820px)] flex-col overflow-hidden rounded-xl border border-default bg-floating shadow-elev-3">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-subtle px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className="grid size-7 place-items-center rounded-lg bg-accent-tint text-accent shrink-0">
              <Brain className="size-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground truncate">分层记忆中心 (Memory Center)</h2>
              <p className="text-[11.5px] text-tertiary truncate">
                管理跨会话持久记忆：项目架构约定 (`MEMORY.md`) 与个人长期偏好 / 审美画像
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onAutoDistill && (
              <button
                type="button"
                onClick={handleTriggerDistill}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-accent/35 bg-accent-tint/70 px-2.5 text-[12px] font-medium text-accent hover:bg-accent-tint transition-colors cursor-pointer"
              >
                <Sparkles className="size-3.5" />
                <span>从当前会话提炼</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadSnapshot()}
              disabled={loading}
              aria-label="刷新"
              className="inline-grid size-7 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
            >
              <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="inline-grid size-7 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex shrink-0 items-center gap-1 border-b border-subtle bg-sunken/30 px-4 py-2">
          <button
            type="button"
            onClick={() => setTab('project')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors cursor-pointer',
              tab === 'project'
                ? 'bg-accent-tint text-accent'
                : 'text-tertiary hover:bg-fill-hover hover:text-foreground',
            )}
          >
            <FolderOpen className="size-3.5" />
            <span>项目记忆 (MEMORY.md)</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('user')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors cursor-pointer',
              tab === 'user'
                ? 'bg-accent-tint text-accent'
                : 'text-tertiary hover:bg-fill-hover hover:text-foreground',
            )}
          >
            <User className="size-3.5" />
            <span>全局偏好与审美记忆</span>
          </button>
        </div>

        {/* Body */}
        {loading && !snapshot ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-tertiary">
            <Spinner className="size-4" />
            <span>正在加载记忆库…</span>
          </div>
        ) : tab === 'project' ? (
          <div className="flex flex-1 min-h-0 flex-col p-4 gap-3 overflow-hidden">
            {/* Target picker + file path */}
            <div className="flex items-center justify-between gap-2 flex-wrap shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-xs text-tertiary">记忆作用域：</span>
                <select
                  value={selectedTargetId}
                  onChange={(e) => setSelectedTargetId(e.target.value)}
                  className="h-7 rounded-md border border-subtle bg-paper px-2 text-xs text-foreground outline-none focus:border-accent/60 [color-scheme:inherit]"
                >
                  {(snapshot?.targets ?? []).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} {t.exists ? '' : '(新建)'}
                    </option>
                  ))}
                </select>
              </div>
              {activeTarget && (
                <span className="font-mono text-[11px] text-tertiary truncate max-w-[360px]" title={activeTarget.memoryPath}>
                  {activeTarget.memoryPath}
                </span>
              )}
            </div>

            {/* Quick Append Bar */}
            <div className="shrink-0 rounded-lg border border-subtle bg-sunken/40 p-2.5 space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={quickHeading}
                  onChange={(e) => setQuickHeading(e.target.value)}
                  placeholder="快速追加条目主题（可选，默认带今日日期）"
                  className="w-60 rounded-md border border-subtle bg-paper px-2 py-1 text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                />
                <input
                  type="text"
                  value={quickNote}
                  onChange={(e) => setQuickNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void handleAppendQuickNote()
                    }
                  }}
                  placeholder="输入一条新的架构约定、踩坑记录或项目偏好，回车追加…"
                  className="flex-1 min-w-0 rounded-md border border-subtle bg-paper px-2.5 py-1 text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                />
                <button
                  type="button"
                  disabled={!quickNote.trim() || saving}
                  onClick={() => void handleAppendQuickNote()}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-accent-solid px-2.5 text-xs font-medium text-on-accent hover:opacity-90 disabled:opacity-45 cursor-pointer"
                >
                  <Plus className="size-3.5" />
                  <span>追加</span>
                </button>
              </div>
            </div>

            {/* Full Markdown editor */}
            <textarea
              value={projectDraft}
              onChange={(e) => setProjectDraft(e.target.value)}
              placeholder="# 项目持久记忆&#10;&#10;记录跨会话需要 Shiori 记住的架构决策、规范与避坑经验…"
              className="flex-1 min-h-0 w-full resize-none rounded-lg border border-subtle bg-paper p-3 font-mono text-[12px] leading-relaxed text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
            />

            <div className="flex shrink-0 items-center justify-between">
              <span className="text-[11px] text-tertiary">
                提示：保存后，新会话会自动在上下文中注入此 MEMORY.md（上限 5000 tokens）
              </span>
              <button
                type="button"
                disabled={saving || !activeTarget}
                onClick={() => void handleSaveProject()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent-solid px-3.5 text-xs font-semibold text-on-accent hover:opacity-90 disabled:opacity-45 cursor-pointer"
              >
                {saving ? <Spinner className="size-3" /> : <Check className="size-3.5" />}
                <span>保存 MEMORY.md</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 min-h-0 flex-col p-4 gap-3 overflow-y-auto">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">长期个人备注与工作习惯 (User Notes)</label>
              <textarea
                rows={5}
                value={userDraft.notes}
                onChange={(e) => setUserDraft((prev) => ({ ...prev, notes: e.target.value }))}
                placeholder="例如：偏好 TypeScript + Bun、回答先给结论再给细节、偏好简洁无冗余的 diff…"
                className="w-full resize-y rounded-lg border border-subtle bg-paper p-2.5 text-xs leading-relaxed text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">审美风格与偏好 (Aesthetics)</label>
                <textarea
                  rows={3}
                  value={userDraft.tasteAesthetics}
                  onChange={(e) => setUserDraft((prev) => ({ ...prev, tasteAesthetics: e.target.value }))}
                  placeholder="例如：纸墨极简、瑞士网格排版、建筑空间感、克制高质感…"
                  className="w-full resize-none rounded-lg border border-subtle bg-paper p-2.5 text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">避雷清单 (Avoid Clichés)</label>
                <textarea
                  rows={3}
                  value={userDraft.tasteAvoid}
                  onChange={(e) => setUserDraft((prev) => ({ ...prev, tasteAvoid: e.target.value }))}
                  placeholder="例如：不要彩虹渐变 SaaS 卡片、不要废话客套、不要无意义表情墙…"
                  className="w-full resize-none rounded-lg border border-subtle bg-paper p-2.5 text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">喜爱的参考作品 / 创作者 (References)</label>
              <input
                type="text"
                value={userDraft.tasteReferences}
                onChange={(e) => setUserDraft((prev) => ({ ...prev, tasteReferences: e.target.value }))}
                placeholder="例如：Linear, Teenage Engineering, 原研哉, Dieter Rams…"
                className="w-full rounded-lg border border-subtle bg-paper px-2.5 py-2 text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
              />
            </div>

            <div className="mt-auto flex items-center justify-between pt-2">
              <span className="text-[11px] text-tertiary">
                保存在 `~/.shiori/preferences.json`，对所有工作区与会话生效
              </span>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveUser()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent-solid px-3.5 text-xs font-semibold text-on-accent hover:opacity-90 disabled:opacity-45 cursor-pointer"
              >
                {saving ? <Spinner className="size-3" /> : <Check className="size-3.5" />}
                <span>保存个人记忆</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
