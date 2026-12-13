/**
 * PromptLibraryDialog — Reusable Prompt Blueprint Library with dynamic {{variable}} forms.
 */

import * as React from 'react'
import {
  BookMarked,
  Copy,
  Plus,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  BUILTIN_PROMPT_TEMPLATES,
  extractTemplateVariables,
  loadCustomPromptTemplates,
  renderPromptTemplate,
  saveCustomPromptTemplates,
  type PromptTemplate,
} from '@/lib/prompt-templates'
import { cn } from '@/lib/utils'

export interface PromptLibraryDialogProps {
  open: boolean
  onClose: () => void
  onInsertPrompt: (text: string) => void
  onSendPrompt: (text: string) => void
}

export function PromptLibraryDialog({
  open,
  onClose,
  onInsertPrompt,
  onSendPrompt,
}: PromptLibraryDialogProps) {
  const [customTemplates, setCustomTemplates] = React.useState<PromptTemplate[]>(() =>
    typeof window !== 'undefined' ? loadCustomPromptTemplates() : [],
  )
  const [query, setQuery] = React.useState('')
  const [selectedId, setSelectedId] = React.useState<string>(BUILTIN_PROMPT_TEMPLATES[0]!.id)
  const [varValues, setVarValues] = React.useState<Record<string, string>>({})
  const [creating, setCreating] = React.useState(false)
  const [newTitle, setNewTitle] = React.useState('')
  const [newDesc, setNewDesc] = React.useState('')
  const [newBody, setNewBody] = React.useState('')

  const allTemplates = React.useMemo(
    () => [...customTemplates, ...BUILTIN_PROMPT_TEMPLATES],
    [customTemplates],
  )

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return allTemplates
    return allTemplates.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.body.toLowerCase().includes(q),
    )
  }, [allTemplates, query])

  const selected = React.useMemo(
    () => allTemplates.find((t) => t.id === selectedId) ?? filtered[0] ?? null,
    [allTemplates, selectedId, filtered],
  )

  const variables = React.useMemo(
    () => (selected ? extractTemplateVariables(selected.body) : []),
    [selected],
  )

  const rendered = React.useMemo(
    () => (selected ? renderPromptTemplate(selected.body, varValues) : ''),
    [selected, varValues],
  )

  React.useEffect(() => {
    setVarValues({})
  }, [selected?.id])

  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const handleSaveCustom = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newTitle.trim() || !newBody.trim()) return
    const created: PromptTemplate = {
      id: `custom-${Date.now().toString(36)}`,
      title: newTitle.trim(),
      category: 'custom',
      description: newDesc.trim() || '自定义 Prompt 模板',
      body: newBody.trim(),
    }
    const next = [created, ...customTemplates]
    setCustomTemplates(next)
    saveCustomPromptTemplates(next)
    setSelectedId(created.id)
    setCreating(false)
    setNewTitle('')
    setNewDesc('')
    setNewBody('')
    toast.success('已保存自定义模板')
  }

  const handleDeleteCustom = (id: string) => {
    const next = customTemplates.filter((t) => t.id !== id)
    setCustomTemplates(next)
    saveCustomPromptTemplates(next)
    if (selectedId === id) setSelectedId(BUILTIN_PROMPT_TEMPLATES[0]!.id)
    toast.success('已删除自定义模板')
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Prompt 模板库"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex h-[min(80vh,650px)] w-[min(92vw,860px)] flex-col overflow-hidden rounded-xl border border-subtle bg-surface-elevated shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-subtle px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className="grid size-7 place-items-center rounded-lg bg-accent-tint text-accent shrink-0">
              <BookMarked className="size-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground truncate">Prompt 模板库 (/prompts)</h2>
              <p className="text-[11.5px] text-tertiary truncate">
                复用高质量工程与创意指令，自动识别 {'{{变量}}'} 占位符并生成交互表单
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-subtle bg-surface px-2.5 text-xs font-medium text-foreground hover:bg-fill-hover cursor-pointer"
            >
              <Plus className="size-3.5 text-accent" />
              <span>{creating ? '返回列表' : '新建模板'}</span>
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

        {/* Body */}
        {creating ? (
          <form onSubmit={handleSaveCustom} className="flex-1 flex flex-col p-4 gap-3 overflow-y-auto">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">模板标题</label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="例如：API 接口契约设计"
                  className="h-8 w-full rounded-md border border-subtle bg-surface-paper px-2.5 text-xs text-foreground outline-none focus:border-accent/60"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">简短说明</label>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="例如：生成 OpenAPI + Zod 校验代码"
                  className="h-8 w-full rounded-md border border-subtle bg-surface-paper px-2.5 text-xs text-foreground outline-none focus:border-accent/60"
                />
              </div>
            </div>
            <div className="flex-1 flex flex-col space-y-1">
              <label className="text-xs font-medium text-foreground">
                Prompt 正文（用 {'{{变量名}}'} 定义可填参数）
              </label>
              <textarea
                required
                value={newBody}
                onChange={(e) => setNewBody(e.target.value)}
                placeholder={'请为 {{resource}} 设计 REST/RPC 接口，满足约束：{{requirements}}'}
                className="flex-1 min-h-[200px] w-full resize-none rounded-lg border border-subtle bg-surface-paper p-3 font-mono text-xs leading-relaxed text-foreground outline-none focus:border-accent/60"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="h-8 rounded-md border border-subtle px-3 text-xs text-tertiary hover:bg-fill-hover cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 rounded-md bg-accent px-4 text-xs font-semibold text-accent-foreground hover:opacity-90 cursor-pointer"
              >
                保存模板
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-1 min-h-0 overflow-hidden">
            {/* Left template list */}
            <div className="w-[270px] shrink-0 border-r border-subtle bg-surface-sunken/40 flex flex-col min-h-0">
              <div className="p-2 border-b border-subtle/60">
                <div className="flex h-7 items-center gap-1.5 rounded-md border border-subtle bg-surface-paper px-2">
                  <Search className="size-3.5 text-tertiary" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索模板…"
                    className="h-full w-full bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-2 space-y-1">
                {filtered.map((tpl) => {
                  const active = tpl.id === selected?.id
                  return (
                    <div
                      key={tpl.id}
                      onClick={() => setSelectedId(tpl.id)}
                      className={cn(
                        'group rounded-lg border px-2.5 py-2 cursor-pointer transition-colors',
                        active
                          ? 'border-accent/50 bg-accent-tint/70 text-foreground'
                          : 'border-transparent hover:border-subtle hover:bg-fill-hover/60',
                      )}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold truncate">{tpl.title}</span>
                        {!tpl.isBuiltIn && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleDeleteCustom(tpl.id)
                            }}
                            aria-label="删除模板"
                            className="opacity-0 group-hover:opacity-100 text-tertiary hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="size-3" />
                          </button>
                        )}
                      </div>
                      <p className="text-[11px] text-tertiary line-clamp-2 mt-0.5">{tpl.description}</p>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Right variable form + live preview */}
            <div className="flex-1 flex flex-col min-w-0 min-h-0">
              {selected ? (
                <>
                  <div className="flex-1 overflow-y-auto p-4 space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                        <Sparkles className="size-3.5 text-accent" />
                        <span>{selected.title}</span>
                      </h3>
                      <p className="text-xs text-tertiary mt-0.5">{selected.description}</p>
                    </div>

                    {variables.length > 0 && (
                      <div className="space-y-2.5 rounded-lg border border-subtle bg-surface p-3">
                        <div className="text-[11px] font-medium uppercase tracking-wider text-tertiary">
                          填写变量参数 ({variables.length})
                        </div>
                        {variables.map((v) => (
                          <div key={v} className="space-y-1">
                            <label className="font-mono text-[11.5px] font-medium text-accent">
                              {`{{${v}}}`}
                            </label>
                            <input
                              type="text"
                              value={varValues[v] ?? ''}
                              onChange={(e) =>
                                setVarValues((prev) => ({ ...prev, [v]: e.target.value }))
                              }
                              placeholder={`输入 ${v}…`}
                              className="h-8 w-full rounded-md border border-subtle bg-surface-paper px-2.5 text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-tertiary">
                        最终 Prompt 预览
                      </div>
                      <pre className="whitespace-pre-wrap break-words rounded-lg border border-subtle bg-surface-sunken/50 p-3 font-sans text-xs leading-relaxed text-foreground/90">
                        {rendered}
                      </pre>
                    </div>
                  </div>

                  <div className="shrink-0 border-t border-subtle bg-surface-sunken/30 px-4 py-3 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onInsertPrompt(rendered)
                        onClose()
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-subtle bg-surface px-3 text-xs font-medium text-foreground hover:bg-fill-hover cursor-pointer"
                    >
                      <Copy className="size-3.5" />
                      <span>填入输入框</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onSendPrompt(rendered)
                        onClose()
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3.5 text-xs font-semibold text-accent-foreground hover:opacity-90 cursor-pointer"
                    >
                      <Send className="size-3.5" />
                      <span>立即发送</span>
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
