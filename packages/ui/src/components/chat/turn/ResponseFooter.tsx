import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, FileText, GitBranch, History, Maximize2, Zap } from 'lucide-react'
import type { MessageGenerationMetrics } from '@craft-agent/core/types'
import { cn } from '../../../lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../tooltip'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  StyledDropdownMenuContent,
  StyledDropdownMenuItem,
} from '../../ui/StyledDropdown'
import { TurnIconButton } from './TurnIconButton'
import { HOVER_REVEAL } from './turn-classes'

interface BranchDropdownProps {
  onBranch: (options?: { newPanel?: boolean }) => void
}

/** Branch trigger (icon button) + its one-item menu, same action as before. */
export function BranchDropdown({ onBranch }: BranchDropdownProps) {
  const { t } = useTranslation()
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <TurnIconButton
              aria-label={t('chat.branchOptions')}
              icon={<GitBranch />}
              className="turn-action-btn select-none"
            />
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{t('chat.branch')}</TooltipContent>
      </Tooltip>

      <StyledDropdownMenuContent align="end" minWidth="min-w-64" sideOffset={6}>
        <StyledDropdownMenuItem onClick={() => onBranch({ newPanel: true })} className="items-start py-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-label">{t('chat.branchFromThisMessage')}</span>
            <span className="max-w-[220px] whitespace-normal text-label-sm text-tertiary">
              {t('chat.branchFromThisMessageDescription')}
            </span>
          </div>
        </StyledDropdownMenuItem>
      </StyledDropdownMenuContent>
    </DropdownMenu>
  )
}

export interface ResponseFooterProps {
  /** Whether the copy action just succeeded (shows ✓ for 2s) */
  copied: boolean
  onCopy: () => void
  /** Open the raw markdown in the code viewer */
  onPopOut?: () => void
  /** Open the fullscreen reader */
  onViewFullscreen?: () => void
  onBranch?: (options?: { newPanel?: boolean }) => void
  /** Open Checkpoint & Rewind timeline pre-selected to this turn */
  onRewind?: () => void
  /** Final turn generation speed metrics (tok/s, TTFT, output tokens) */
  generationMetrics?: MessageGenerationMetrics
  /**
   * 'answer': quiet icon row under the answer, revealed on hover/focus of the answer.
   * 'plan': bottom bar of the plan card, always visible (it holds the Accept action).
   */
  variant: 'answer' | 'plan'
  /** Right-aligned content (Accept plan) */
  trailing?: React.ReactNode
}

/**
 * Response footer (spec §7.4 "Turn footer"): Copy · Markdown · Fullscreen · Branch as named
 * 24px icon buttons with tooltips — the same actions as the former text buttons.
 */
export function ResponseFooter({
  copied,
  onCopy,
  onPopOut,
  onViewFullscreen,
  onBranch,
  onRewind,
  generationMetrics,
  variant,
  trailing,
}: ResponseFooterProps) {
  const { t } = useTranslation()
  const copyLabel = copied ? t('common.copied') : t('common.copy')

  const speedBadge = generationMetrics && generationMetrics.tokensPerSecond > 0 ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-tertiary select-none hover:text-foreground transition-colors">
          <Zap className="size-3 text-accent/80" aria-hidden="true" />
          <span>{generationMetrics.isEstimated ? '~' : ''}{generationMetrics.tokensPerSecond.toFixed(1)} tok/s</span>
          {generationMetrics.ttftMs !== undefined && generationMetrics.ttftMs > 0 && (
            <span className="opacity-70">· {(generationMetrics.ttftMs / 1000).toFixed(1)}s</span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <div className="space-y-0.5 text-[11px] font-mono tabular-nums">
          <div>纯解码速度：{generationMetrics.isEstimated ? '~' : ''}{generationMetrics.tokensPerSecond.toFixed(1)} tok/s</div>
          <div>输出：{generationMetrics.outputTokens.toLocaleString()} tokens{generationMetrics.isEstimated ? '（估算）' : '（含思考/工具参数）'}</div>
          {generationMetrics.ttftMs !== undefined && (
            <div>首字延迟 (TTFT)：{(generationMetrics.ttftMs / 1000).toFixed(2)}s</div>
          )}
          <div>纯解码 (Decode)：{(generationMetrics.durationMs / 1000).toFixed(2)}s</div>
          {generationMetrics.prefillDurationMs !== undefined && generationMetrics.prefillDurationMs >= 100 && (
            <div>等待 Prefill：{(generationMetrics.prefillDurationMs / 1000).toFixed(2)}s</div>
          )}
          {generationMetrics.toolDurationMs !== undefined && generationMetrics.toolDurationMs >= 100 && (
            <div>工具执行：{(generationMetrics.toolDurationMs / 1000).toFixed(2)}s</div>
          )}
          {generationMetrics.totalDurationMs !== undefined && generationMetrics.totalDurationMs > generationMetrics.durationMs + 200 && (
            <div>整轮总耗时：{(generationMetrics.totalDurationMs / 1000).toFixed(1)}s</div>
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  ) : null

  return (
    <div
      data-touch-reveal={variant === 'answer' ? 'true' : undefined}
      className={cn(
        'flex min-w-0 items-center gap-0.5',
        variant === 'answer'
          ? '-ml-1'
          : 'border-t border-subtle px-2 py-1.5'
      )}
    >
      <div
        className={cn(
          'flex items-center gap-0.5',
          variant === 'answer' && cn(HOVER_REVEAL, 'group-hover/answer:opacity-100 group-hover/answer:duration-instant group-focus-within/answer:opacity-100')
        )}
      >
      <TurnIconButton
        aria-label={copyLabel}
        tooltip
        icon={copied ? <Check className="size-3.5 text-success" /> : <Copy />}
        onClick={onCopy}
        className="turn-action-btn select-none"
      />
      {onPopOut && (
        <TurnIconButton
          aria-label={t('turnCard.viewAsMarkdown')}
          tooltip
          icon={<FileText />}
          onClick={onPopOut}
          className="turn-action-btn select-none"
        />
      )}
      {onViewFullscreen && (
        <TurnIconButton
          aria-label={t('common.viewFullscreen')}
          tooltip
          icon={<Maximize2 />}
          onClick={onViewFullscreen}
          className="turn-action-btn select-none"
        />
      )}
      {onBranch && <BranchDropdown onBranch={onBranch} />}
      {onRewind && (
        <TurnIconButton
          aria-label={t('checkpoint.rewindToTurn', { defaultValue: '回滚到此轮 (Rewind)' })}
          tooltip
          icon={<History />}
          onClick={onRewind}
          className="turn-action-btn select-none"
        />
      )}
      </div>
      {(speedBadge || trailing) && (
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {speedBadge}
          {trailing}
        </div>
      )}
    </div>
  )
}
