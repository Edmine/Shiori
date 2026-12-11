import { useAtom } from 'jotai'
import { useTranslation } from 'react-i18next'
import { SlidersHorizontal } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger, type TurnDisplayMode } from '@craft-agent/ui'
import { cn } from '@/lib/utils'
import { cycleTurnDisplayMode, turnDisplayModeAtom } from '@/atoms/turn-density'

const MODE_LABELS: Record<TurnDisplayMode, { key: string; fallback: string; descKey: string; descFallback: string }> = {
  concise: {
    key: 'turnCard.density.concise',
    fallback: '简洁',
    descKey: 'turnCard.density.conciseDesc',
    descFallback: '仅显示安静的阶段进度，隐藏工具参数与细节',
  },
  informative: {
    key: 'turnCard.density.informative',
    fallback: '标准',
    descKey: 'turnCard.density.informativeDesc',
    descFallback: '显示操作意图、文件名与关键改动摘要',
  },
  detailed: {
    key: 'turnCard.density.detailed',
    fallback: '开发者',
    descKey: 'turnCard.density.detailedDesc',
    descFallback: '完整显示命令参数、工具标识与调试细节',
  },
}

interface TurnDensityChipProps {
  compact?: boolean
}

export function TurnDensityChip({ compact = false }: TurnDensityChipProps) {
  const { t } = useTranslation()
  const [mode, setMode] = useAtom(turnDisplayModeAtom)
  const meta = MODE_LABELS[mode]
  const label = t(meta.key, meta.fallback)

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => setMode(cycleTurnDisplayMode(mode))}
          aria-label={`${t('turnCard.density.title', '执行日志密度')}: ${label}`}
          className={cn(
            'input-toolbar-btn motion-press state-overlay inline-flex h-control shrink-0 items-center justify-center gap-1 rounded-full px-2',
            'text-label-sm select-none transition-colors duration-micro',
            mode === 'concise'
              ? 'bg-accent-tint/60 text-accent-text'
              : 'bg-foreground/[0.04] text-tertiary hover:text-secondary',
          )}
        >
          <SlidersHorizontal className="size-3 shrink-0" aria-hidden="true" />
          {!compact && <span className="@max-[36rem]/panel:hidden">{label}</span>}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-[260px]">
        <div className="space-y-0.5">
          <div className="font-medium">
            {t('turnCard.density.title', '执行日志密度')}：{label}
          </div>
          <div className="text-tertiary">{t(meta.descKey, meta.descFallback)}</div>
          <div className="text-tertiary">{t('turnCard.density.clickToSwitch', '点击切换 简洁 / 标准 / 开发者')}</div>
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
