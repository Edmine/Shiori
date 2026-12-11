import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Minimize2, Sparkles, Zap } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { formatTokenCount } from './model-picker-helpers'
import type { getContextDisplay, getContextDisplayLabels } from './context-display'

export interface ContextUsageChipProps {
  display: ReturnType<typeof getContextDisplay>
  labels: ReturnType<typeof getContextDisplayLabels>
  isProcessing: boolean
  isCompacting?: boolean
  /** Show the ring meter next to the percent */
  showMeter?: boolean
  /** Manual /compact fallback tucked quietly inside the popover footer */
  onCompact?: () => void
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
  onCompact,
  side = 'bottom',
  align = 'end',
  className,
}: ContextUsageChipProps) {
  const { t } = useTranslation()
  const [open, setOpen] = React.useState(false)

  if (display.percent === null || display.isStale) return null

  const isCritical = display.percent >= 85 || display.showWarning
  const opt = display.optimization
  const hasShadowReady = Boolean(opt?.shadowReady)
  const hasSmartSavings = Boolean(opt && opt.savedTokens > 0)
  const hasCacheHit = display.cacheHitPercent !== null && display.cacheReadTokens !== null
  const canManualCompact = Boolean(onCompact && display.canCompact && !isProcessing && !isCompacting)

  const handleManualCompact = () => {
    if (!canManualCompact || !onCompact) return
    setOpen(false)
    onCompact()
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

        {/* Quiet Manual Fallback Footer */}
        {onCompact && display.canCompact && (
          <div className="border-t border-subtle px-2 py-1.5 bg-foreground/[0.015]">
            <button
              type="button"
              disabled={!canManualCompact}
              onClick={handleManualCompact}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12px] transition-colors duration-micro',
                canManualCompact
                  ? 'text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer'
                  : 'text-tertiary/50 cursor-not-allowed',
              )}
            >
              <span className="inline-flex items-center gap-1.5">
                <Minimize2 className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {isProcessing || isCompacting
                    ? t('chat.contextUsage.waitToCompact')
                    : t('chat.contextUsage.manualCompact', '手动立即压缩')}
                </span>
              </span>
              <span className="font-mono text-[10.5px] text-tertiary/70">/compact</span>
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
