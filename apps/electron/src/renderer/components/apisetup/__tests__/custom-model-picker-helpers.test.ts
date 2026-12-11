import { describe, expect, it } from 'bun:test'
import {
  deselectFilteredModels,
  mergeUniqueModels,
  pickPreferredDefaultModel,
  resolveInitialFetchedSelection,
  selectFilteredModels,
  setDefaultCustomModel,
  toggleModelSelection,
} from '../custom-model-picker-helpers'

describe('custom-model-picker-helpers', () => {
  it('imports ALL fetched models by default (e.g. 69-model relay) instead of keeping only 1', () => {
    const fetched = Array.from({ length: 69 }, (_, i) => `relay/model-${i}`)
    fetched[25] = 'claude-sonnet-4-6'

    const selected = resolveInitialFetchedSelection([], fetched)
    expect(selected).toHaveLength(69)
    expect(selected[0]).toBe('claude-sonnet-4-6')
    expect(new Set(selected).size).toBe(69)
  })

  it('replaces legacy placeholder defaults with full fetched model list', () => {
    const placeholders = ['openai/gpt-5.2', 'openai/gpt-5-mini']
    const fetched = ['deepseek-chat', 'gpt-4o', 'qwen-max']

    const selected = resolveInitialFetchedSelection(placeholders, fetched, placeholders)
    expect(selected).toEqual(['gpt-4o', 'deepseek-chat', 'qwen-max'])
  })

  it('preserves user-configured selection when editing an existing connection', () => {
    const existing = ['my-relay/a', 'my-relay/b']
    const fetched = ['my-relay/a', 'my-relay/b', 'my-relay/c', 'my-relay/d']

    const selected = resolveInitialFetchedSelection(existing, fetched)
    expect(selected).toEqual(existing)
  })

  it('supports toggling, promoting default to index 0, and filtered batch select/deselect', () => {
    let selected = ['m1', 'm2', 'm3']
    selected = setDefaultCustomModel(selected, 'm3')
    expect(selected).toEqual(['m3', 'm1', 'm2'])

    selected = toggleModelSelection(selected, 'm1')
    expect(selected).toEqual(['m3', 'm2'])

    selected = selectFilteredModels(selected, ['m2', 'm4', 'm5'])
    expect(selected).toEqual(['m3', 'm2', 'm4', 'm5'])

    selected = deselectFilteredModels(selected, ['m2', 'm4'])
    expect(selected).toEqual(['m3', 'm5'])

    expect(mergeUniqueModels(['a', 'b'], ['b', 'c', ''])).toEqual(['a', 'b', 'c'])
    expect(pickPreferredDefaultModel(['foo', 'gemini-2.5-pro'])).toBe('gemini-2.5-pro')
  })
})
