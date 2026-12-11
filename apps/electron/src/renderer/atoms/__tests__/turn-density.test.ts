import { describe, expect, it } from 'bun:test'
import {
  DEFAULT_TURN_DISPLAY_MODE,
  TURN_DISPLAY_MODE_STORAGE_KEY,
  cycleTurnDisplayMode,
  isTurnDisplayMode,
  loadStoredTurnDisplayMode,
  saveStoredTurnDisplayMode,
} from '../turn-density'

describe('turn-density helpers', () => {
  it('validates allowed three-tier density modes', () => {
    expect(isTurnDisplayMode('concise')).toBe(true)
    expect(isTurnDisplayMode('informative')).toBe(true)
    expect(isTurnDisplayMode('detailed')).toBe(true)
    expect(isTurnDisplayMode('verbose')).toBe(false)
    expect(isTurnDisplayMode(null)).toBe(false)
  })

  it('cycles concise -> informative -> detailed -> concise', () => {
    expect(cycleTurnDisplayMode('concise')).toBe('informative')
    expect(cycleTurnDisplayMode('informative')).toBe('detailed')
    expect(cycleTurnDisplayMode('detailed')).toBe('concise')
  })

  it('reads and writes safely from storage with informative fallback', () => {
    const map = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v) },
    }

    expect(loadStoredTurnDisplayMode(fakeStorage)).toBe(DEFAULT_TURN_DISPLAY_MODE)

    saveStoredTurnDisplayMode('concise', fakeStorage)
    expect(map.get(TURN_DISPLAY_MODE_STORAGE_KEY)).toBe('concise')
    expect(loadStoredTurnDisplayMode(fakeStorage)).toBe('concise')

    map.set(TURN_DISPLAY_MODE_STORAGE_KEY, 'corrupted-value')
    expect(loadStoredTurnDisplayMode(fakeStorage)).toBe(DEFAULT_TURN_DISPLAY_MODE)
  })
})
