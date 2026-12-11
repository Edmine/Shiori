import { atom } from 'jotai'
import type { TurnDisplayMode } from '@craft-agent/ui'

export const TURN_DISPLAY_MODE_STORAGE_KEY = 'shiori.turnDisplayMode'
export const TURN_DISPLAY_MODES: readonly TurnDisplayMode[] = ['concise', 'informative', 'detailed'] as const
export const DEFAULT_TURN_DISPLAY_MODE: TurnDisplayMode = 'informative'

export function isTurnDisplayMode(value: unknown): value is TurnDisplayMode {
  return typeof value === 'string' && (TURN_DISPLAY_MODES as readonly string[]).includes(value)
}

export function cycleTurnDisplayMode(current: TurnDisplayMode): TurnDisplayMode {
  const index = TURN_DISPLAY_MODES.indexOf(current)
  if (index < 0) return DEFAULT_TURN_DISPLAY_MODE
  return TURN_DISPLAY_MODES[(index + 1) % TURN_DISPLAY_MODES.length]!
}

export function loadStoredTurnDisplayMode(storage?: Pick<Storage, 'getItem'>): TurnDisplayMode {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    const raw = store?.getItem(TURN_DISPLAY_MODE_STORAGE_KEY)
    return isTurnDisplayMode(raw) ? raw : DEFAULT_TURN_DISPLAY_MODE
  } catch {
    return DEFAULT_TURN_DISPLAY_MODE
  }
}

export function saveStoredTurnDisplayMode(mode: TurnDisplayMode, storage?: Pick<Storage, 'setItem'>): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    store?.setItem(TURN_DISPLAY_MODE_STORAGE_KEY, mode)
  } catch {
    // Ignore storage quota/sandbox errors
  }
}

const baseTurnDisplayModeAtom = atom<TurnDisplayMode>(loadStoredTurnDisplayMode())

export const turnDisplayModeAtom = atom(
  (get) => get(baseTurnDisplayModeAtom),
  (_get, set, next: TurnDisplayMode) => {
    const safeMode = isTurnDisplayMode(next) ? next : DEFAULT_TURN_DISPLAY_MODE
    set(baseTurnDisplayModeAtom, safeMode)
    saveStoredTurnDisplayMode(safeMode)
  },
)
