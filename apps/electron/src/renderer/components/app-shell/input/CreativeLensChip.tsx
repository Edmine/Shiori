import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Sparkles, Check, PencilLine } from 'lucide-react'
import {
  CREATIVE_LENSES,
  CREATIVE_LENS_IDS,
  isCreativeLensId,
  type CreativeLensId,
} from '@craft-agent/shared/prompts/creative-lenses'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

const STORAGE_KEY = 'shiori:creative-lens'

interface CustomLensContent {
  name?: string
  guidance?: string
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
      guidance: draftGuidance.trim() || undefined,
    }
    setCustom(next)
    window.electronAPI?.setCustomCreativeLens?.(next).catch(() => {
      // Ignore IPC errors
    })
    setEditing(false)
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
      <PopoverContent align="start" side="top" className="w-72 p-1.5">
        <div className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] font-medium text-tertiary">
          <Sparkles className="size-3.5" />
          <span>{isZh ? '美学透镜 · Creative Lens' : 'Creative Lens'}</span>
        </div>
        {editing ? (
          <div className="flex flex-col gap-2 px-2 pb-2 pt-1">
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
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-tertiary">
                {isZh ? '风格指引（会注入到系统提示词）' : 'Style guidance (injected into the system prompt)'}
              </span>
              <textarea
                value={draftGuidance}
                onChange={(e) => setDraftGuidance(e.target.value)}
                placeholder={isZh
                  ? '用自然语言描述你想要的表达姿态——语气、节奏、审美取向、要避免的套路……'
                  : 'Describe the voice you want — tone, rhythm, aesthetic direction, clichés to avoid…'}
                rows={6}
                maxLength={4000}
                className="resize-y rounded-md border border-border bg-transparent px-2 py-1.5 text-xs leading-relaxed text-primary outline-none focus:border-accent"
              />
            </label>
            <div className="flex items-center justify-end gap-1.5">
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
                              className="rounded p-0.5 text-tertiary opacity-0 transition-opacity group-hover:opacity-100 hover:text-primary cursor-pointer"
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
