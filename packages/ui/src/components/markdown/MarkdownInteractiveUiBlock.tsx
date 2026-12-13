/**
 * MarkdownInteractiveUiBlock - Renders ```shiori-ui (and ```interactive-ui) code blocks
 * as sandboxed interactive widgets with live theme sync, auto-resize, and a safe two-way
 * action bridge (`window.shiori.send` / `sendAction` / `data-shiori-send`) back to the chat.
 *
 * Security:
 * - iframe uses `sandbox="allow-scripts allow-forms"` WITHOUT `allow-same-origin`,
 *   so widget scripts run in an opaque origin with zero access to Electron APIs or parent DOM.
 * - Strict CSP blocks all external network requests (`default-src 'none'; connect-src 'none'`).
 * - postMessage events validate both `event.source === iframe.contentWindow` and a unique
 *   per-mount `instanceId`, with rate-limiting to prevent runaway scripts from flooding turns.
 */

import * as React from 'react'
import {
  BookmarkPlus,
  Check,
  Code2,
  Columns2,
  Crosshair,
  Download,
  Eye,
  Maximize2,
  Monitor,
  Moon,
  PanelRight,
  RotateCcw,
  Send,
  Smartphone,
  Sparkles,
  Sun,
  Tablet,
  X,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '../../lib/utils'
import { usePlatform } from '../../context/PlatformContext'
import { CodeBlock } from './CodeBlock'
import { PreviewOverlay } from '../overlay/PreviewOverlay'
import { CopyButton } from '../overlay/CopyButton'
import {
  PreviewBlockAction,
  PreviewBlockError,
  PreviewBlockFrame,
  PreviewBlockHeader,
  PreviewBlockLoading,
} from './PreviewBlockChrome'
import { useInteractiveUi } from './InteractiveUiContext'
import {
  INTERACTIVE_UI_DEFAULT_HEIGHT,
  buildInspectModePostMessage,
  buildInteractiveUiDocument,
  buildStandaloneExportHtml,
  buildThemePostMessage,
  getDefaultThemeSnapshot,
  normalizeInteractiveUiVersionKey,
  parseInteractiveUiBridgeMessage,
  parseInteractiveUiSpec,
  readHostThemeSnapshot,
  toExportHtmlFilename,
  type InspectedUiElement,
  type InteractiveUiThemeSnapshot,
} from './interactive-ui-helpers'

const ACTION_COOLDOWN_MS = 400

class InteractiveUiErrorBoundary extends React.Component<
  { children: React.ReactNode; fallback: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false }
  static getDerivedStateFromError() {
    return { hasError: true }
  }
  componentDidCatch(error: Error) {
    console.warn('[MarkdownInteractiveUiBlock] Render failed, falling back to CodeBlock:', error)
  }
  render() {
    if (this.state.hasError) return this.props.fallback
    return this.props.children
  }
}

export interface MarkdownInteractiveUiBlockProps {
  code: string
  className?: string
}

export function MarkdownInteractiveUiBlock({ code, className }: MarkdownInteractiveUiBlockProps) {
  const { t } = useTranslation()
  const { onReadFile, onCopyToClipboard } = usePlatform()
  const interactiveUi = useInteractiveUi()
  const isStreaming = Boolean(interactiveUi?.isStreaming)

  const spec = React.useMemo(() => parseInteractiveUiSpec(code), [code])

  const [loadedHtml, setLoadedHtml] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [viewMode, setViewMode] = React.useState<'preview' | 'split' | 'code'>('preview')
  const [editedHtml, setEditedHtml] = React.useState<string | null>(null)
  const [debouncedEditedHtml, setDebouncedEditedHtml] = React.useState<string | null>(null)
  const [selectedVersion, setSelectedVersion] = React.useState<number | null>(null)
  const [isFullscreen, setIsFullscreen] = React.useState(false)
  const [reloadNonce, setReloadNonce] = React.useState(0)
  const [frameHeight, setFrameHeight] = React.useState<number>(
    spec?.height ?? INTERACTIVE_UI_DEFAULT_HEIGHT,
  )
  const [feedbackBadge, setFeedbackBadge] = React.useState<string | null>(null)
  const [savedPageSlug, setSavedPageSlug] = React.useState<string | undefined>(undefined)
  const [isPersisting, setIsPersisting] = React.useState(false)
  const [viewportMode, setViewportMode] = React.useState<'desktop' | 'tablet' | 'mobile'>('desktop')
  const [themeOverride, setThemeOverride] = React.useState<'auto' | 'light' | 'dark'>('auto')
  const [inspectActive, setInspectActive] = React.useState(false)
  const [pickedElement, setPickedElement] = React.useState<InspectedUiElement | null>(null)
  const [inspectInstruction, setInspectInstruction] = React.useState('')

  const inlineIframeRef = React.useRef<HTMLIFrameElement | null>(null)
  const overlayIframeRef = React.useRef<HTMLIFrameElement | null>(null)
  const lastActionAtRef = React.useRef(0)
  const feedbackTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const baseId = React.useId()
  const inlineInstanceId = `${baseId}-inline-${reloadNonce}`
  const overlayInstanceId = `${baseId}-overlay-${reloadNonce}`

  // Capture initial theme snapshot once per reload; subsequent theme switches are synced via postMessage
  const initialThemeRef = React.useRef<InteractiveUiThemeSnapshot>(readHostThemeSnapshot())
  const [themeMode, setThemeMode] = React.useState<'light' | 'dark'>(initialThemeRef.current.mode)

  React.useEffect(() => {
    if (spec?.height) {
      setFrameHeight(spec.height)
    }
  }, [spec?.height])

  // Load file-backed HTML when spec uses `src`
  React.useEffect(() => {
    if (!spec?.src || !onReadFile || isStreaming) return
    let cancelled = false
    setLoading(true)
    setError(null)
    onReadFile(spec.src)
      .then((content) => {
        if (!cancelled) setLoadedHtml(content)
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to read interactive UI file')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [spec?.src, onReadFile, isStreaming])

  const baseHtml = spec?.html ?? loadedHtml ?? ''
  const widgetTitle = spec?.title || t('preview.interactiveUi', '交互视图')

  // Resolve multi-version timeline (v1, v2, v3...) for widgets sharing the same normalized title in this session
  const versionEntries = React.useMemo(() => {
    const key = normalizeInteractiveUiVersionKey(widgetTitle)
    return interactiveUi?.versionsByTitle?.get(key) ?? []
  }, [interactiveUi?.versionsByTitle, widgetTitle])

  const defaultVersionNumber = React.useMemo(() => {
    if (versionEntries.length < 2) return null
    const exact = versionEntries.find((v) => v.html === baseHtml)
    return exact?.version ?? versionEntries[versionEntries.length - 1]?.version ?? null
  }, [versionEntries, baseHtml])

  const activeVersionNumber = selectedVersion ?? defaultVersionNumber
  const versionHtml = React.useMemo(() => {
    if (selectedVersion === null) return baseHtml
    return versionEntries.find((v) => v.version === selectedVersion)?.html ?? baseHtml
  }, [selectedVersion, versionEntries, baseHtml])

  // Debounce live split editor updates so iframe hot-reloads smoothly without flicker
  React.useEffect(() => {
    if (editedHtml === null) {
      setDebouncedEditedHtml(null)
      return
    }
    const timer = setTimeout(() => setDebouncedEditedHtml(editedHtml), 240)
    return () => clearTimeout(timer)
  }, [editedHtml])

  const rawHtml = debouncedEditedHtml ?? versionHtml
  const editorSource = editedHtml ?? versionHtml
  const isDirty = editedHtml !== null && editedHtml !== versionHtml
  const showSource = viewMode === 'code'

  const inlineSrcDoc = React.useMemo(() => {
    if (!rawHtml || isStreaming) return ''
    return buildInteractiveUiDocument(rawHtml, {
      instanceId: inlineInstanceId,
      theme: initialThemeRef.current,
    })
  }, [rawHtml, isStreaming, inlineInstanceId])

  const overlaySrcDoc = React.useMemo(() => {
    if (!rawHtml || !isFullscreen || isStreaming) return ''
    return buildInteractiveUiDocument(rawHtml, {
      instanceId: overlayInstanceId,
      theme: readHostThemeSnapshot(),
    })
  }, [rawHtml, isFullscreen, isStreaming, overlayInstanceId])

  const flashFeedback = React.useCallback((text: string) => {
    setFeedbackBadge(text)
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = setTimeout(() => setFeedbackBadge(null), 2400)
  }, [])

  const effectiveThemeMode: 'light' | 'dark' = themeOverride === 'auto' ? themeMode : themeOverride

  const pushThemeToIframes = React.useCallback(
    (snapshot: InteractiveUiThemeSnapshot) => {
      if (inlineIframeRef.current?.contentWindow) {
        inlineIframeRef.current.contentWindow.postMessage(
          buildThemePostMessage(inlineInstanceId, snapshot),
          '*',
        )
      }
      if (overlayIframeRef.current?.contentWindow) {
        overlayIframeRef.current.contentWindow.postMessage(
          buildThemePostMessage(overlayInstanceId, snapshot),
          '*',
        )
      }
    },
    [inlineInstanceId, overlayInstanceId],
  )

  const handleToggleThemeOverride = React.useCallback(() => {
    const nextMode: 'light' | 'dark' = effectiveThemeMode === 'dark' ? 'light' : 'dark'
    setThemeOverride(nextMode)
    pushThemeToIframes(getDefaultThemeSnapshot(nextMode))
  }, [effectiveThemeMode, pushThemeToIframes])

  const handleToggleInspect = React.useCallback(() => {
    const next = !inspectActive
    setInspectActive(next)
    if (next) setPickedElement(null)
    if (inlineIframeRef.current?.contentWindow) {
      inlineIframeRef.current.contentWindow.postMessage(
        buildInspectModePostMessage(inlineInstanceId, next),
        '*',
      )
    }
    if (overlayIframeRef.current?.contentWindow) {
      overlayIframeRef.current.contentWindow.postMessage(
        buildInspectModePostMessage(overlayInstanceId, next),
        '*',
      )
    }
  }, [inspectActive, inlineInstanceId, overlayInstanceId])

  const handleSendPickedEdit = React.useCallback(() => {
    if (!pickedElement || !inspectInstruction.trim() || !interactiveUi?.onAction) return
    const styleSummary = Object.entries(pickedElement.styles)
      .filter(([, v]) => Boolean(v))
      .map(([k, v]) => `${k}: ${v}`)
      .join('; ')
    const prompt = [
      `请针对「${widgetTitle}」画布中我点选的以下元素进行修改：`,
      `- 元素选择器：\`${pickedElement.selector}\` (\`<${pickedElement.tag}>\`)`,
      pickedElement.text ? `- 元素文本：「${pickedElement.text}」` : '',
      styleSummary ? `- 当前样式：\`${styleSummary}\`` : '',
      `- 我的修改要求：${inspectInstruction.trim()}`,
      '',
      '请直接输出更新后的完整 `shiori-ui` 代码块。',
    ]
      .filter(Boolean)
      .join('\n')

    interactiveUi.onAction({
      message: prompt,
      label: `点选修改 <${pickedElement.tag}>`,
      data: pickedElement,
      widgetTitle,
    })
    setPickedElement(null)
    setInspectInstruction('')
    flashFeedback('已发送精准修改指令')
  }, [pickedElement, inspectInstruction, interactiveUi, widgetTitle, flashFeedback])

  // Watch root theme changes and live-push CSS variables into mounted iframes
  React.useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const syncTheme = () => {
      const snapshot = readHostThemeSnapshot()
      initialThemeRef.current = snapshot
      setThemeMode(snapshot.mode)
      if (themeOverride === 'auto') {
        pushThemeToIframes(snapshot)
      }
    }
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    })
    return () => observer.disconnect()
  }, [themeOverride, pushThemeToIframes])

  React.useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
    }
  }, [])

  // Handle sandboxed iframe postMessage events (auto-resize + two-way session actions + clipboard)
  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const isInlineSource = Boolean(
        inlineIframeRef.current?.contentWindow &&
          event.source === inlineIframeRef.current.contentWindow,
      )
      const isOverlaySource = Boolean(
        overlayIframeRef.current?.contentWindow &&
          event.source === overlayIframeRef.current.contentWindow,
      )
      if (!isInlineSource && !isOverlaySource) return

      const expectedId = isInlineSource ? inlineInstanceId : overlayInstanceId
      const parsed = parseInteractiveUiBridgeMessage(event.data, expectedId)
      if (!parsed) return

      if (parsed.type === 'resize') {
        if (isInlineSource && !spec?.height) {
          setFrameHeight(parsed.height)
        }
        return
      }

      if (parsed.type === 'copy') {
        if (onCopyToClipboard) {
          void onCopyToClipboard(parsed.text)
        } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(parsed.text)
        }
        flashFeedback(t('preview.interactiveUiCopied', '已复制'))
        return
      }

      if (parsed.type === 'inspect_pick') {
        setInspectActive(false)
        setPickedElement(parsed.element)
        return
      }

      if (parsed.type === 'action') {
        if (isStreaming || !interactiveUi?.onAction) return
        const now = Date.now()
        if (now - lastActionAtRef.current < ACTION_COOLDOWN_MS) return
        lastActionAtRef.current = now

        interactiveUi.onAction({
          message: parsed.message,
          label: parsed.label,
          data: parsed.data,
          widgetTitle,
        })
        flashFeedback(t('preview.interactiveUiSent', '已发送到会话'))
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [
    inlineInstanceId,
    overlayInstanceId,
    spec?.height,
    onCopyToClipboard,
    flashFeedback,
    isStreaming,
    interactiveUi,
    widgetTitle,
    t,
  ])

  const handleReload = React.useCallback(() => {
    initialThemeRef.current = readHostThemeSnapshot()
    setReloadNonce((n) => n + 1)
  }, [])

  const handleExportHtml = React.useCallback(() => {
    const htmlToExport = editorSource || rawHtml
    if (!htmlToExport) return
    const standalone = buildStandaloneExportHtml(htmlToExport, {
      title: widgetTitle,
      theme: readHostThemeSnapshot(),
    })
    const blob = new Blob([standalone], { type: 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = toExportHtmlFilename(widgetTitle)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    flashFeedback(t('preview.interactiveUiExported', '已导出 HTML'))
  }, [editorSource, rawHtml, widgetTitle, flashFeedback, t])

  const handleSaveAsPage = React.useCallback(async () => {
    const htmlToSave = editorSource || rawHtml
    if (!htmlToSave || !interactiveUi?.onSaveAsPage || isPersisting) return
    setIsPersisting(true)
    try {
      const standalone = buildStandaloneExportHtml(htmlToSave, {
        title: widgetTitle,
        theme: readHostThemeSnapshot(),
      })
      const saved = await interactiveUi.onSaveAsPage({
        title: widgetTitle,
        html: standalone,
        existingSlug: savedPageSlug,
      })
      if (saved?.slug) {
        setSavedPageSlug(saved.slug)
        flashFeedback(t('preview.interactiveUiSavedPage', '已存为 Page'))
      }
    } finally {
      setIsPersisting(false)
    }
  }, [editorSource, rawHtml, interactiveUi, isPersisting, widgetTitle, savedPageSlug, flashFeedback, t])

  const handlePinToPanel = React.useCallback(async () => {
    const htmlToPin = editorSource || rawHtml
    if (!htmlToPin || !interactiveUi?.onPinToPanel || isPersisting) return
    setIsPersisting(true)
    try {
      const standalone = buildStandaloneExportHtml(htmlToPin, {
        title: widgetTitle,
        theme: readHostThemeSnapshot(),
      })
      const pinned = await interactiveUi.onPinToPanel({
        title: widgetTitle,
        html: standalone,
        existingSlug: savedPageSlug,
      })
      if (pinned?.slug) {
        setSavedPageSlug(pinned.slug)
        flashFeedback(t('preview.interactiveUiPinned', '已钉到分屏'))
      }
    } finally {
      setIsPersisting(false)
    }
  }, [editorSource, rawHtml, interactiveUi, isPersisting, widgetTitle, savedPageSlug, flashFeedback, t])

  const fallback = <CodeBlock code={code} language="html" mode="full" className={className} />

  if (!spec) {
    return fallback
  }

  return (
    <InteractiveUiErrorBoundary fallback={fallback}>
      <PreviewBlockFrame className={className}>
        <PreviewBlockHeader icon={<Sparkles />} title={widgetTitle}>
          {feedbackBadge && (
            <span className="mr-1 inline-flex items-center gap-1 rounded-full bg-accent-tint px-2 py-0.5 text-[11px] font-medium text-accent-text">
              <Check className="size-3" />
              {feedbackBadge}
            </span>
          )}
          {!isStreaming && versionEntries.length >= 2 && (
            <div
              role="group"
              aria-label="画布版本历史"
              className="mr-1 inline-flex items-center rounded-md border border-subtle bg-paper/70 p-0.5"
            >
              {versionEntries.map((v) => {
                const isActive = v.version === activeVersionNumber
                return (
                  <button
                    key={v.version}
                    type="button"
                    onClick={() => {
                      setSelectedVersion(v.version)
                      setEditedHtml(null)
                    }}
                    title={`切换到版本 v${v.version}`}
                    className={cn(
                      'h-5 rounded-[4px] px-1.5 font-mono text-[10.5px] transition-colors cursor-pointer',
                      isActive
                        ? 'bg-accent-tint font-semibold text-accent'
                        : 'text-tertiary hover:text-foreground',
                    )}
                  >
                    v{v.version}
                  </button>
                )
              })}
            </div>
          )}
          {isDirty && (
            <button
              type="button"
              onClick={() => setEditedHtml(null)}
              title="还原手动修改"
              className="mr-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
            >
              已修改 · 重置
            </button>
          )}
          {!isStreaming && rawHtml && (
            <>
              {!showSource && (
                <div className="mr-1 inline-flex items-center rounded-md border border-subtle bg-paper/70 p-0.5">
                  <button
                    type="button"
                    aria-label="桌面视口 (100%)"
                    title="桌面视口 (100%)"
                    onClick={() => setViewportMode('desktop')}
                    className={cn(
                      'inline-grid size-5 place-items-center rounded-[4px] transition-colors cursor-pointer',
                      viewportMode === 'desktop' ? 'bg-accent-tint text-accent' : 'text-tertiary hover:text-foreground',
                    )}
                  >
                    <Monitor className="size-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="平板视口 (768px)"
                    title="平板视口 (768px)"
                    onClick={() => setViewportMode('tablet')}
                    className={cn(
                      'inline-grid size-5 place-items-center rounded-[4px] transition-colors cursor-pointer',
                      viewportMode === 'tablet' ? 'bg-accent-tint text-accent' : 'text-tertiary hover:text-foreground',
                    )}
                  >
                    <Tablet className="size-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="手机视口 (390px)"
                    title="手机视口 (390px)"
                    onClick={() => setViewportMode('mobile')}
                    className={cn(
                      'inline-grid size-5 place-items-center rounded-[4px] transition-colors cursor-pointer',
                      viewportMode === 'mobile' ? 'bg-accent-tint text-accent' : 'text-tertiary hover:text-foreground',
                    )}
                  >
                    <Smartphone className="size-3" />
                  </button>
                </div>
              )}
              {!showSource && interactiveUi?.onAction && (
                <PreviewBlockAction
                  aria-label={inspectActive ? '退出点选元素模式' : '点选画布元素精准修改 (Click-to-Edit)'}
                  icon={<Crosshair className={cn(inspectActive && 'text-accent')} />}
                  onClick={handleToggleInspect}
                />
              )}
              {!showSource && (
                <PreviewBlockAction
                  aria-label={effectiveThemeMode === 'dark' ? '切换浅色画布预览' : '切换深色画布预览'}
                  icon={effectiveThemeMode === 'dark' ? <Sun /> : <Moon />}
                  onClick={handleToggleThemeOverride}
                />
              )}
              {interactiveUi?.onPinToPanel && (
                <PreviewBlockAction
                  aria-label={t('preview.pinToPanel', '钉到侧边分屏')}
                  icon={<PanelRight />}
                  onClick={() => void handlePinToPanel()}
                />
              )}
              {interactiveUi?.onSaveAsPage && (
                <PreviewBlockAction
                  aria-label={t('preview.saveAsPage', '保存为持久 Page')}
                  icon={<BookmarkPlus />}
                  onClick={() => void handleSaveAsPage()}
                />
              )}
              <PreviewBlockAction
                aria-label={t('preview.reloadWidget', '重置视图')}
                icon={<RotateCcw />}
                onClick={handleReload}
              />
              <PreviewBlockAction
                aria-label={t('preview.exportHtml', '导出 HTML')}
                icon={<Download />}
                onClick={handleExportHtml}
              />
              <PreviewBlockAction
                aria-label={viewMode === 'split' ? '退出实时双栏编辑' : '实时双栏编辑 (代码 + 预览)'}
                icon={<Columns2 className={cn(viewMode === 'split' && 'text-accent')} />}
                onClick={() => setViewMode((m) => (m === 'split' ? 'preview' : 'split'))}
              />
              <PreviewBlockAction
                aria-label={showSource ? t('preview.viewPreview', '查看预览') : t('preview.viewSource', '查看源码')}
                icon={showSource ? <Eye /> : <Code2 />}
                onClick={() => setViewMode((m) => (m === 'code' ? 'preview' : 'code'))}
              />
              <PreviewBlockAction
                aria-label={t('common.viewFullscreen')}
                icon={<Maximize2 />}
                onClick={() => setIsFullscreen(true)}
              />
            </>
          )}
        </PreviewBlockHeader>

        {isStreaming ? (
          <PreviewBlockLoading className="min-h-[140px]">
            {t('preview.interactiveUiStreaming', '正在生成交互界面…')}
          </PreviewBlockLoading>
        ) : showSource ? (
          <div className="max-h-[420px] overflow-auto">
            <CodeBlock code={editorSource || code} language="html" mode="minimal" className="border-0 rounded-none" />
          </div>
        ) : viewMode === 'split' && inlineSrcDoc ? (
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-subtle bg-paper">
            <div className="flex flex-col min-h-[340px] max-h-[560px]">
              <div className="shrink-0 flex items-center justify-between border-b border-subtle bg-sunken/40 px-3 py-1 text-[11px] text-tertiary">
                <span>实时编辑 HTML / CSS / JS（自动热更新右侧预览）</span>
                <span className="font-mono">{editorSource.length} chars</span>
              </div>
              <textarea
                value={editorSource}
                onChange={(e) => setEditedHtml(e.target.value)}
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.key === 'Tab') {
                    e.preventDefault()
                    const el = e.currentTarget
                    const start = el.selectionStart
                    const end = el.selectionEnd
                    const next = `${editorSource.slice(0, start)}  ${editorSource.slice(end)}`
                    setEditedHtml(next)
                    requestAnimationFrame(() => {
                      el.selectionStart = el.selectionEnd = start + 2
                    })
                  }
                }}
                className="flex-1 w-full resize-none bg-paper p-3 font-mono text-[12px] leading-relaxed text-foreground outline-none"
              />
            </div>
            <div className="min-h-[340px] max-h-[560px] overflow-auto bg-paper">
              <iframe
                key={inlineInstanceId}
                ref={inlineIframeRef}
                sandbox="allow-scripts allow-forms"
                srcDoc={inlineSrcDoc}
                title={widgetTitle}
                className="block w-full border-0 bg-paper"
                style={{ height: `${Math.max(340, frameHeight)}px` }}
              />
            </div>
          </div>
        ) : loading ? (
          <PreviewBlockLoading className="h-[240px]">
            {t('common.loading')}
          </PreviewBlockLoading>
        ) : error ? (
          <PreviewBlockError>{error}</PreviewBlockError>
        ) : inlineSrcDoc ? (
          <div className="relative w-full bg-sunken/30">
            {inspectActive && (
              <div className="flex items-center justify-between gap-2 border-b border-accent/30 bg-accent-tint/50 px-3 py-1.5 text-[11.5px] text-accent">
                <span>拾取模式已开启：请在画布中直接点击你想修改的任意按钮、卡片或文字</span>
                <button
                  type="button"
                  onClick={handleToggleInspect}
                  className="text-[11px] underline hover:opacity-80 cursor-pointer"
                >
                  取消
                </button>
              </div>
            )}
            <div
              className={cn(
                'mx-auto w-full transition-[max-width] duration-200',
                viewportMode === 'tablet' && 'max-w-[768px] my-2 rounded-lg border border-subtle shadow-sm overflow-hidden',
                viewportMode === 'mobile' && 'max-w-[390px] my-2 rounded-xl border border-subtle shadow-md overflow-hidden',
              )}
            >
              <iframe
                key={inlineInstanceId}
                ref={inlineIframeRef}
                sandbox="allow-scripts allow-forms"
                srcDoc={inlineSrcDoc}
                title={widgetTitle}
                className="block w-full border-0 bg-paper"
                style={{ height: `${frameHeight}px` }}
              />
            </div>
            {pickedElement && interactiveUi?.onAction && (
              <div className="border-t border-accent/30 bg-accent-tint/35 px-3 py-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="shrink-0 rounded bg-accent-solid px-1.5 py-0.5 font-mono text-[10px] font-semibold text-on-accent">
                      &lt;{pickedElement.tag}&gt;
                    </span>
                    <span className="truncate font-mono text-secondary" title={pickedElement.selector}>
                      {pickedElement.selector}
                    </span>
                    {pickedElement.text && (
                      <span className="truncate text-tertiary">“{pickedElement.text}”</span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPickedElement(null)}
                    aria-label="取消选中"
                    className="shrink-0 text-tertiary hover:text-foreground cursor-pointer"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    autoFocus
                    value={inspectInstruction}
                    onChange={(e) => setInspectInstruction(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        handleSendPickedEdit()
                      } else if (e.key === 'Escape') {
                        setPickedElement(null)
                      }
                    }}
                    placeholder="输入对这个元素的修改意见（如：改成玻璃拟态、字号大一号、换暖色调）…"
                    className="flex-1 min-w-0 rounded-md border border-subtle bg-paper px-2.5 py-1 text-[12px] text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                  />
                  <button
                    type="button"
                    disabled={!inspectInstruction.trim()}
                    onClick={handleSendPickedEdit}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-accent-solid px-2.5 text-[11.5px] font-semibold text-on-accent hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    <Send className="size-3" />
                    <span>精准修改</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <PreviewBlockLoading className="h-[180px]">
            {t('common.loading')}
          </PreviewBlockLoading>
        )}
      </PreviewBlockFrame>

      <PreviewOverlay
        isOpen={isFullscreen}
        onClose={() => setIsFullscreen(false)}
        theme={effectiveThemeMode}
        typeBadge={{
          icon: Sparkles,
          label: t('preview.interactiveUi', '交互视图'),
          variant: 'purple',
        }}
        title={widgetTitle}
        headerActions={
          <div className="flex items-center gap-1.5">
            {interactiveUi?.onPinToPanel && (
              <PreviewBlockAction
                aria-label={t('preview.pinToPanel', '钉到侧边分屏')}
                icon={<PanelRight />}
                onClick={() => {
                  setIsFullscreen(false)
                  void handlePinToPanel()
                }}
              />
            )}
            {interactiveUi?.onSaveAsPage && (
              <PreviewBlockAction
                aria-label={t('preview.saveAsPage', '保存为持久 Page')}
                icon={<BookmarkPlus />}
                onClick={() => void handleSaveAsPage()}
              />
            )}
            <PreviewBlockAction
              aria-label={t('preview.exportHtml', '导出 HTML')}
              icon={<Download />}
              onClick={handleExportHtml}
            />
            <CopyButton content={editorSource || rawHtml || code} />
          </div>
        }
      >
        <div className="h-full w-full bg-paper">
          {overlaySrcDoc && (
            <iframe
              key={overlayInstanceId}
              ref={overlayIframeRef}
              sandbox="allow-scripts allow-forms"
              srcDoc={overlaySrcDoc}
              title={widgetTitle}
              className="block h-full w-full border-0 bg-paper"
            />
          )}
        </div>
      </PreviewOverlay>
    </InteractiveUiErrorBoundary>
  )
}
