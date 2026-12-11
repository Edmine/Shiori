import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Sparkles, Check, PencilLine, FileUp, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  CREATIVE_LENSES,
  CREATIVE_LENS_IDS,
  isCreativeLensId,
  type CreativeLensId,
} from '@craft-agent/shared/prompts/creative-lenses'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

const STORAGE_KEY = 'shiori:creative-lens'
const CUSTOM_LENS_MAX_CHARS = 100_000
const ACCEPTED_PROMPT_EXTENSIONS = /\.(md|markdown|txt)$/i

interface CustomLensContent {
  name?: string
  guidance?: string
}

function deriveLensNameFromFilename(filename: string): string {
  return filename.replace(ACCEPTED_PROMPT_EXTENSIONS, '').trim().slice(0, 80)
}

function loadStoredLens(): CreativeLensId {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (isCreativeLensId(raw)) return raw
  } catch {
    // Ignore storage errors in restricted environments
  }
  return 'natural'
}

function applyLensToDocument(lens: CreativeLensId): void {
  if (typeof document === 'undefined') return
  if (lens === 'natural') {
    delete document.documentElement.dataset.creativeLens
  } else {
    document.documentElement.dataset.creativeLens = lens
  }
}

export interface CreativeLensChipProps {
  disabled?: boolean
  compact?: boolean
}

export function CreativeLensChip({ disabled = false, compact = false }: CreativeLensChipProps) {
  const { i18n } = useTranslation()
  const isZh = (i18n.language || '').toLowerCase().startsWith('zh')
  const [lens, setLens] = React.useState<CreativeLensId>(() => loadStoredLens())
  const [open, setOpen] = React.useState(false)
  const [custom, setCustom] = React.useState<CustomLensContent>({})
  const [editing, setEditing] = React.useState(false)
  const [draftName, setDraftName] = React.useState('')
  const [draftGuidance, setDraftGuidance] = React.useState('')
  const [isDraggingFile, setIsDraggingFile] = React.useState(false)
  const fileInputRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    applyLensToDocument(lens)
  }, [lens])

  // Hydrate from persisted backend preferences.json on mount
  React.useEffect(() => {
    let cancelled = false
    window.electronAPI?.getCreativeLens?.().then((persisted) => {
      if (!cancelled && isCreativeLensId(persisted)) {
        setLens(persisted)
        try {
          window.localStorage.setItem(STORAGE_KEY, persisted)
        } catch {
          // Ignore storage errors
        }
      }
    }).catch(() => {
      // Ignore IPC errors in non-Electron environments
    })
    window.electronAPI?.getCustomCreativeLens?.().then((content) => {
      if (!cancelled && content) setCustom(content)
    }).catch(() => {
      // Ignore IPC errors
    })
    return () => { cancelled = true }
  }, [])

  const handleSelect = (next: CreativeLensId) => {
    setLens(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Ignore storage errors
    }
    window.electronAPI?.setCreativeLens?.(next).catch(() => {
      // Ignore IPC errors
    })
    if (next !== 'custom') setOpen(false)
  }

  const openEditor = () => {
    setDraftName(custom.name ?? '')
    setDraftGuidance(custom.guidance ?? '')
    setEditing(true)
  }

  const saveCustom = () => {
    const next: CustomLensContent = {
      name: draftName.trim() || undefined,
      guidance: draftGuidance.trim().slice(0, CUSTOM_LENS_MAX_CHARS) || undefined,
    }
    setCustom(next)
    window.electronAPI?.setCustomCreativeLens?.(next).catch(() => {
      // Ignore IPC errors
    })
    if (next.guidance && lens !== 'custom') {
      handleSelect('custom')
    }
    setEditing(false)
  }

  const importPromptFile = React.useCallback(async (file: File) => {
    if (!ACCEPTED_PROMPT_EXTENSIONS.test(file.name) && file.type && !file.type.startsWith('text/')) {
      toast.error(isZh ? '仅支持导入 .md 或 .txt 文本文件' : 'Only .md or .txt files are supported')
      return
    }
    try {
      const rawText = await file.text()
      const trimmed = rawText.trim()
      if (!trimmed) {
        toast.error(isZh ? '所选文件内容为空' : 'Selected file is empty')
        return
      }
      const truncated = trimmed.length > CUSTOM_LENS_MAX_CHARS
      const finalBody = truncated ? trimmed.slice(0, CUSTOM_LENS_MAX_CHARS) : trimmed
      setDraftGuidance(finalBody)
      setDraftName((prev) => prev.trim() ? prev : deriveLensNameFromFilename(file.name))
      if (truncated) {
        toast.warning(
          isZh
            ? `文件超过 ${CUSTOM_LENS_MAX_CHARS.toLocaleString()} 字上限，已自动保留前 ${CUSTOM_LENS_MAX_CHARS.toLocaleString()} 字`
            : `File exceeded ${CUSTOM_LENS_MAX_CHARS.toLocaleString()} chars and was truncated`,
        )
      } else {
        toast.success(
          isZh
            ? `已导入「${file.name}」（${finalBody.length.toLocaleString()} 字）`
            : `Imported "${file.name}" (${finalBody.length.toLocaleString()} chars)`,
        )
      }
    } catch (error) {
      toast.error(isZh ? '读取文件失败' : 'Failed to read file', {
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }, [isZh])

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void importPromptFile(file)
  }

  const handleDropFile = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDraggingFile(false)
    const file = e.dataTransfer.files?.[0]
    if (file) void importPromptFile(file)
  }

  const current = CREATIVE_LENSES[lens]
  const isActive = lens !== 'natural'
  const customDisplayName = custom.name?.trim() || (isZh ? '自定义' : 'Custom')
  const chipName = lens === 'custom' ? customDisplayName : (isZh ? current.zhName : current.name)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          title={`${chipName} — ${isZh ? current.zhTagline : current.tagline}`}
          className={cn(
            'inline-flex h-control items-center gap-1.5 rounded-md px-2 text-xs transition-colors cursor-pointer select-none',
            isActive
              ? 'bg-fill-subtle text-primary font-medium'
              : 'text-tertiary hover:bg-fill-hover hover:text-secondary',
            disabled && 'opacity-50 pointer-events-none',
          )}
        >
          <span
            className="inline-block size-2 rounded-full shrink-0"
            style={{
              backgroundColor: current.accentHint ?? 'currentColor',
              opacity: isActive ? 0.9 : 0.45,
            }}
          />
          {!compact && (
            <span className="truncate max-w-[96px]">
              {isActive ? chipName : (isZh ? '透镜' : 'Lens')}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className={cn('p-1.5', editing ? 'w-96' : 'w-72')}>
        <div className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] font-medium text-tertiary">
          <Sparkles className="size-3.5" />
          <span>{isZh ? '美学透镜 · Creative Lens' : 'Creative Lens'}</span>
        </div>
        {editing ? (
          <div
            className={cn(
              'flex flex-col gap-2 rounded-md px-2 pb-2 pt-1 transition-colors',
              isDraggingFile && 'bg-accent-tint/40 ring-1 ring-accent',
            )}
            onDragOver={(e) => {
              e.preventDefault()
              if (!isDraggingFile) setIsDraggingFile(true)
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setIsDraggingFile(false)
              }
            }}
            onDrop={handleDropFile}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              className="hidden"
              onChange={handleFileInputChange}
            />
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-tertiary">{isZh ? '透镜名字' : 'Lens name'}</span>
              <input
                type="text"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder={isZh ? '例如：冷峻侦探 · 极简主义' : 'e.g. Noir Minimalist'}
                maxLength={80}
                className="h-7 rounded-md border border-border bg-transparent px-2 text-xs text-primary outline-none focus:border-accent"
              />
            </label>
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-tertiary">
                  {isZh ? '风格指引（支持导入或拖入 .md 文件）' : 'Style guidance (import or drop .md file)'}
                </span>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-5 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-accent hover:bg-fill-hover cursor-pointer"
                >
                  <FileUp className="size-3" />
                  <span>{isZh ? '导入 .md' : 'Import .md'}</span>
                </button>
              </div>
              <textarea
                value={draftGuidance}
                onChange={(e) => setDraftGuidance(e.target.value)}
                placeholder={isZh
                  ? '描述你想要的表达姿态，或点击右上角「导入 .md」/ 直接把 .md 文件拖到这里……'
                  : 'Describe the voice you want, or click "Import .md" / drop a .md file here…'}
                rows={8}
                maxLength={CUSTOM_LENS_MAX_CHARS}
                className="max-h-64 resize-y rounded-md border border-border bg-transparent px-2 py-1.5 text-xs leading-relaxed text-primary outline-none focus:border-accent"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] tabular-nums text-tertiary">
                <span>
                  {isZh
                    ? `${draftGuidance.length.toLocaleString()} / ${CUSTOM_LENS_MAX_CHARS.toLocaleString()} 字`
                    : `${draftGuidance.length.toLocaleString()} / ${CUSTOM_LENS_MAX_CHARS.toLocaleString()} chars`}
                </span>
                {draftGuidance.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setDraftGuidance('')}
                    title={isZh ? '清空指引' : 'Clear guidance'}
                    className="inline-flex items-center gap-0.5 text-tertiary hover:text-foreground cursor-pointer"
                  >
                    <Trash2 className="size-3" />
                    <span>{isZh ? '清空' : 'Clear'}</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="h-6 rounded-md px-2 text-[11px] text-tertiary hover:bg-fill-hover cursor-pointer"
                >
                  {isZh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="button"
                  onClick={saveCustom}
                  className="h-6 rounded-md bg-accent px-2 text-[11px] font-medium text-accent-fg hover:opacity-90 cursor-pointer"
                >
                  {isZh ? '保存' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {CREATIVE_LENS_IDS.map((id) => {
              const def = CREATIVE_LENSES[id]
              const selected = id === lens
              const isCustom = id === 'custom'
              const displayName = isCustom
                ? (custom.name?.trim() || (isZh ? def.zhName : def.name))
                : (isZh ? def.zhName : def.name)
              const tagline = isCustom && custom.guidance?.trim()
                ? custom.guidance.trim().slice(0, 60) + (custom.guidance.trim().length > 60 ? '…' : '')
                : (isZh ? def.zhTagline : def.tagline)
              return (
                <div key={id} className="group relative">
                  <button
                    type="button"
                    onClick={() => {
                      handleSelect(id)
                      if (isCustom && !custom.guidance?.trim()) openEditor()
                    }}
                    className={cn(
                      'flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors cursor-pointer',
                      selected ? 'bg-fill-subtle text-primary' : 'hover:bg-fill-hover text-secondary',
                    )}
                  >
                    <span
                      className="mt-1.5 inline-block size-2 shrink-0 rounded-full"
                      style={{
                        backgroundColor: def.accentHint ?? 'currentColor',
                        opacity: def.accentHint ? 0.9 : 0.35,
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-primary truncate">{displayName}</span>
                        <span className="flex items-center gap-1 shrink-0">
                          {isCustom && (
                            <span
                              role="button"
                              tabIndex={-1}
                              title={isZh ? '编辑自定义透镜' : 'Edit custom lens'}
                              onClick={(e) => {
                                e.stopPropagation()
                                openEditor()
                              }}
                              className="rounded p-0.5 text-tertiary opacity-60 transition-opacity group-hover:opacity-100 hover:bg-fill-hover hover:text-primary cursor-pointer"
                            >
                              <PencilLine className="size-3" />
                            </span>
                          )}
                          {selected && <Check className="size-3.5 text-accent" />}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-tertiary line-clamp-2">{tagline}</p>
                    </div>
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
