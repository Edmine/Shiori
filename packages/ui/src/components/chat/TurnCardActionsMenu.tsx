import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Check, MoreHorizontal, FileDiff, ArrowUpRight, SlidersHorizontal } from 'lucide-react'
import { SimpleDropdown, SimpleDropdownItem } from '../ui/SimpleDropdown'
import { TurnIconButton } from './turn/TurnIconButton'
import type { TurnDisplayMode } from './TurnCard'

export interface TurnCardActionsMenuProps {
  /** Callback to open turn details in a new window */
  onOpenDetails?: () => void
  /** Callback to open all edits/writes in multi-file diff view */
  onOpenMultiFileDiff?: () => void
  /** Whether this turn has any Edit or Write activities */
  hasEditOrWriteActivities?: boolean
  /** Current execution density mode */
  displayMode?: TurnDisplayMode
  /** Callback to change execution density mode */
  onDisplayModeChange?: (mode: TurnDisplayMode) => void
  /** Additional className for the trigger button */
  className?: string
}

const DENSITY_OPTIONS: ReadonlyArray<{
  mode: TurnDisplayMode
  labelKey: string
  fallback: string
}> = [
  { mode: 'concise', labelKey: 'turnCard.density.concise', fallback: '简洁' },
  { mode: 'informative', labelKey: 'turnCard.density.informative', fallback: '标准' },
  { mode: 'detailed', labelKey: 'turnCard.density.detailed', fallback: '开发者' },
]

/**
 * TurnCardActionsMenu - Dropdown menu for TurnCard header actions
 *
 * Shows:
 * - "View file changes" when turn has Edit/Write activities
 * - "View turn details" always
 * - Three-tier execution log density switcher when `onDisplayModeChange` is supplied
 */
export function TurnCardActionsMenu({
  onOpenDetails,
  onOpenMultiFileDiff,
  hasEditOrWriteActivities,
  displayMode,
  onDisplayModeChange,
  className,
}: TurnCardActionsMenuProps) {
  const { t } = useTranslation()
  const [isOpen, setIsOpen] = React.useState(false)

  // Don't render if no actions available
  if (!onOpenDetails && !onOpenMultiFileDiff && !onDisplayModeChange) {
    return null
  }

  return (
    <SimpleDropdown
      align="end"
      onOpenChange={setIsOpen}
      trigger={
        <TurnIconButton
          aria-label={t('turnCard.moreActions')}
          aria-expanded={isOpen}
          aria-haspopup="menu"
          icon={<MoreHorizontal />}
          className={className}
        />
      }
    >
      {onOpenMultiFileDiff && hasEditOrWriteActivities && (
        <SimpleDropdownItem
          onClick={onOpenMultiFileDiff}
          icon={<FileDiff />}
        >
          {t('chat.viewFileChanges')}
        </SimpleDropdownItem>
      )}
      {onOpenDetails && (
        <SimpleDropdownItem
          onClick={onOpenDetails}
          icon={<ArrowUpRight />}
        >
          {t('chat.viewTurnDetails')}
        </SimpleDropdownItem>
      )}
      {onDisplayModeChange && (
        <div className="mt-1 border-t border-foreground/8 pt-1">
          <div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground select-none">
            {t('turnCard.density.title', '执行日志密度')}
          </div>
          {DENSITY_OPTIONS.map((opt) => {
            const active = displayMode === opt.mode
            return (
              <SimpleDropdownItem
                key={opt.mode}
                onClick={() => onDisplayModeChange(opt.mode)}
                icon={active ? <Check /> : <SlidersHorizontal className="opacity-45" />}
              >
                {t(opt.labelKey, opt.fallback)}
              </SimpleDropdownItem>
            )
          })}
        </div>
      )}
    </SimpleDropdown>
  )
}
