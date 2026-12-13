import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { BarChart3, Brain, Minimize2, Sparkles, Zap } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { formatTokenCount } from './model-picker-helpers'
import type { getContextDisplay, getContextDisplayLabels } from './context-display'

export interface ContextXRayBreakdown {
  userTokens: number
  assistantTokens: number
  toolTokens: number
  otherTokens: number
}

export interface ContextUsageChipProps {
  display: ReturnType<typeof getContextDisplay>
  labels: ReturnType<typeof getContextDisplayLabels>
  isProcessing: boolean
  isCompacting?: boolean
  /** Show the ring meter next to the percent */
  showMeter?: boolean
  /** Optional X-Ray token breakdown by category */
  breakdown?: ContextXRayBreakdown | null
  /** Manual /compact trigger (optionally with a focus instruction) */
  onCompact?: (focus?: string) => void
  /** Open the Layered Memory Center modal */
  onOpenMemory?: () => void
  /** Open the Usage/Cost & Visual Hooks Studio modal */
  onOpenTelemetry?: () => void
  /** Popover anchor side (defaults to 'bottom' for ChatHeader placement) */
  side?: 'top' | 'bottom'
  align?: 'start' | 'center' | 'end'
  className?: string
}

/** Minimal ring meter: smooth stroke fill matching the paper/ink topbar chrome. */
function UsageRing({ percent, isCompacting }: { percent: number; isCompacting?: boolean }) {
  const radius = 5.5
  const circumference = 2 * Math.PI * radius
  const filled = Math.min(Math.max(percent, 0), 100) / 100
  return (
    <svg
      viewBox="0 0 14 14"
      className={cn('size-3.5 shrink-0 -rotate-90', isCompacting && 'animate-spin')}
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r={radius} fill="none" stroke="currentColor" strokeOpacity={0.22} strokeWidth={1.75} />
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        className="transition-[stroke-dasharray] duration-normal ease-out"
        strokeDasharray={`${circumference * (isCompacting ? 0.35 : filled)} ${circumference}`}
      />
    </svg>
  )
}

/**
 * Calm context-engine status capsule for the chat header.
 *
 * Clicking NEVER fires `/compact` directly; instead it opens a layered popover
 * showing live occupancy, prompt cache hit rate, L0/L1 smart trim savings, and
 * L2 shadow pre-warm readiness. Manual compaction is tucked quietly in the footer
 * as a low-emphasis fallback.
 */
export function ContextUsageChip({
  display,
  labels,
  isProcessing,
  isCompacting = false,
  showMeter = true,
  breakdown,
  onCompact,
  onOpenMemory,
  onOpenTelemetry,
  side = 'bottom',
  align = 'end',
  className,
}: ContextUsageChipProps) {
  const { t } = useTranslation()
  const [open, setOpen] = React.useState(false)
  const [compactFocus, setCompactFocus] = React.useState('')

  if (display.percent === null || display.isStale) return null

  const isCritical = display.percent >= 85 || display.showWarning
  const opt = display.optimization
  const hasShadowReady = Boolean(opt?.shadowReady)
  const hasSmartSavings = Boolean(opt && opt.savedTokens > 0)
  const hasCacheHit = display.cacheHitPercent !== null && display.cacheReadTokens !== null
  const canManualCompact = Boolean(onCompact && display.canCompact && !isProcessing && !isCompacting)

  const breakdownTotal = breakdown
    ? Math.max(1, breakdown.userTokens + breakdown.assistantTokens + breakdown.toolTokens + breakdown.otherTokens)
    : 0

  const handleManualCompact = () => {
    if (!canManualCompact || !onCompact) return
    const focus = compactFocus.trim()
    setCompactFocus('')
    setOpen(false)
    onCompact(focus || undefined)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${labels.window}: ${display.percent}%`}
          aria-expanded={open}
          className={cn(
            'titlebar-no-drag inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2',
            'text-[12px] tabular-nums select-none transition-colors duration-micro cursor-pointer',
            'focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2',
            open
              ? 'bg-accent-tint text-accent font-medium'
              : isCritical
                ? 'bg-info-tint text-info font-medium hover:bg-info-tint/80'
                : 'text-tertiary hover:bg-fill-hover hover:text-foreground',
            className,
          )}
        >
          {showMeter && <UsageRing percent={display.percent} isCompacting={isCompacting} />}
          <span>{display.percent}%</span>
          {hasShadowReady && !isCompacting && (
            <span
              className="size-1.5 rounded-full bg-info"
              aria-hidden="true"
            />
          )}
        </button>
      </PopoverTrigger>

      <PopoverContent
        side={side}
        align={align}
        sideOffset={8}
        className="w-[292px] p-0 overflow-hidden"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {/* Occupancy Header & Meter */}
        <div className="px-3.5 py-3 space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-label font-medium text-foreground">
              {labels.window}
            </span>
            <span className="text-label-sm font-mono tabular-nums text-secondary">
              {labels.usage}
            </span>
          </div>

          <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.08]">
            <div
              className={cn(
                'h-full rounded-full transition-[width] duration-normal',
                isCritical ? 'bg-info' : 'bg-accent-solid/80',
              )}
              style={{ width: `${Math.min(100, Math.max(2, display.percent))}%` }}
            />
            {/* Subtle 60% shadow pre-warm threshold tick */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-background/70"
              style={{ left: '60%' }}
              aria-hidden="true"
            />
          </div>

          <div className="flex items-center justify-between gap-2 text-[11.5px]">
            <span className="inline-flex items-center gap-1 text-tertiary">
              {isCompacting ? (
                <span className="text-info font-medium">
                  {t('chat.contextUsage.compacting', '正在自动压缩上下文…')}
                </span>
              ) : hasShadowReady ? (
                <>
                  <Zap className="size-3 text-info shrink-0" aria-hidden="true" />
                  <span className="text-info">{t('chat.contextUsage.shadowReady')}</span>
                </>
              ) : (
                <span>{t('chat.contextUsage.autoManaged', '智能自动管理中')}</span>
              )}
            </span>
            <span className="tabular-nums text-tertiary">{display.percent}%</span>
          </div>
        </div>

        {/* Live Telemetry Rows: Prompt Cache Hit Rate & Smart Trim Savings */}
        {(hasCacheHit || hasSmartSavings) && (
          <div className="border-t border-subtle px-3.5 py-2.5 space-y-2 text-[12px]">
            {hasCacheHit && display.cacheHitPercent !== null && display.cacheReadTokens !== null && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-secondary">
                  {t('chat.contextUsage.cacheHitLabel', '提示缓存命中')}
                </span>
                <span className="font-mono text-[11.5px] tabular-nums text-foreground">
                  {display.cacheHitPercent}%
                  <span className="ml-1.5 text-tertiary">
                    ({formatTokenCount(display.cacheReadTokens)})
                  </span>
                </span>
              </div>
            )}

            {hasSmartSavings && opt && (
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1 text-secondary">
                  <Sparkles className="size-3 text-success shrink-0" aria-hidden="true" />
                  <span>{t('chat.contextUsage.smartTrimLabel', '智能瘦身')}</span>
                </span>
                <span className="font-mono text-[11.5px] tabular-nums text-success">
                  -{formatTokenCount(opt.savedTokens)}
                  {opt.foldedItems > 0 && (
                    <span className="ml-1 text-tertiary font-sans">
                      · {opt.foldedItems}
                    </span>
                  )}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Context X-Ray: Estimated Token Breakdown by Category */}
        {breakdown && breakdownTotal > 1 && (
          <div className="border-t border-subtle px-3.5 py-2.5 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-medium text-tertiary uppercase tracking-wider">
              <span>Context X-Ray 分项解剖</span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-foreground/[0.06]">
              {breakdown.userTokens > 0 && (
                <div
                  title={`用户指令: ~${formatTokenCount(breakdown.userTokens)}`}
                  className="h-full bg-sky-500/80"
                  style={{ width: `${(breakdown.userTokens / breakdownTotal) * 100}%` }}
                />
              )}
              {breakdown.assistantTokens > 0 && (
                <div
                  title={`助手回复: ~${formatTokenCount(breakdown.assistantTokens)}`}
                  className="h-full bg-accent-solid/85"
                  style={{ width: `${(breakdown.assistantTokens / breakdownTotal) * 100}%` }}
                />
              )}
              {breakdown.toolTokens > 0 && (
                <div
                  title={`工具输出: ~${formatTokenCount(breakdown.toolTokens)}`}
                  className="h-full bg-amber-500/80"
                  style={{ width: `${(breakdown.toolTokens / breakdownTotal) * 100}%` }}
                />
              )}
              {breakdown.otherTokens > 0 && (
                <div
                  title={`系统/记忆/缓存开销: ~${formatTokenCount(breakdown.otherTokens)}`}
                  className="h-full bg-zinc-400/60"
                  style={{ width: `${(breakdown.otherTokens / breakdownTotal) * 100}%` }}
                />
              )}
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-secondary">
                  <span className="size-1.5 rounded-full bg-sky-500/80" />用户
                </span>
                <span className="font-mono tabular-nums text-tertiary">{formatTokenCount(breakdown.userTokens)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-secondary">
                  <span className="size-1.5 rounded-full bg-accent-solid/85" />回复
                </span>
                <span className="font-mono tabular-nums text-tertiary">{formatTokenCount(breakdown.assistantTokens)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-secondary">
                  <span className="size-1.5 rounded-full bg-amber-500/80" />工具输出
                </span>
                <span className="font-mono tabular-nums text-tertiary">{formatTokenCount(breakdown.toolTokens)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-secondary">
                  <span className="size-1.5 rounded-full bg-zinc-400/60" />系统/记忆
                </span>
                <span className="font-mono tabular-nums text-tertiary">{formatTokenCount(breakdown.otherTokens)}</span>
              </div>
            </div>
          </div>
        )}

        {/* Quiet Manual Fallback Footer + Focused /compact + Memory + Telemetry */}
        {(onCompact && display.canCompact) || onOpenMemory || onOpenTelemetry ? (
          <div className="border-t border-subtle px-2.5 py-2 bg-foreground/[0.015] space-y-1.5">
            {onCompact && display.canCompact && (
              <>
                <input
                  type="text"
                  disabled={!canManualCompact}
                  value={compactFocus}
                  onChange={(e) => setCompactFocus(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      handleManualCompact()
                    }
                  }}
                  placeholder="压缩保留重点（可选，如：保留 API 契约）"
                  className="w-full rounded-md border border-subtle bg-surface-paper px-2 py-1 text-[11.5px] text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={!canManualCompact}
                  onClick={handleManualCompact}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12px] transition-colors duration-micro',
                    canManualCompact
                      ? 'text-secondary hover:bg-fill-hover hover:text-foreground cursor-pointer'
                      : 'text-tertiary/50 cursor-not-allowed',
                  )}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Minimize2 className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {isProcessing || isCompacting
                        ? t('chat.contextUsage.waitToCompact')
                        : compactFocus.trim()
                          ? '按重点定向压缩'
                          : t('chat.contextUsage.manualCompact', '手动立即压缩')}
                    </span>
                  </span>
                  <span className="font-mono text-[10.5px] text-tertiary/70">/compact</span>
                </button>
              </>
            )}
            {onOpenMemory && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onOpenMemory()
                }}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12px] text-secondary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Brain className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
                  <span>打开分层记忆中心 (Memory)</span>
                </span>
                <span className="text-[10.5px] text-tertiary">/memory</span>
              </button>
            )}
            {onOpenTelemetry && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onOpenTelemetry()
                }}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12px] text-secondary hover:bg-fill-hover hover:text-foreground transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <BarChart3 className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
                  <span>用量仪表盘 & Hooks 工作室</span>
                </span>
                <span className="text-[10.5px] text-tertiary">/cost</span>
              </button>
            )}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
