/**
 * Pure state helpers for multi-model custom/relay endpoint selection in ApiKeyInput.
 */

const PREFERRED_DEFAULT_PATTERNS: readonly RegExp[] = [
  /claude[-_.]?(sonnet|4|3\.7)/i,
  /gpt[-_.]?5/i,
  /gpt[-_.]?4o/i,
  /gemini[-_.]?(2\.5|3)[-_.]?pro/i,
  /deepseek[-_.]?(chat|v3|v4)/i,
  /claude/i,
  /gpt[-_.]?4/i,
]

export function mergeUniqueModels(existing: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of [...existing, ...incoming]) {
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function toggleModelSelection(selected: readonly string[], modelId: string): string[] {
  const id = modelId.trim()
  if (!id) return [...selected]
  if (selected.includes(id)) {
    return selected.filter((item) => item !== id)
  }
  return [...selected, id]
}

/**
 * Promote `modelId` to position 0 (connection default model).
 * Automatically adds it if not yet selected.
 */
export function setDefaultCustomModel(selected: readonly string[], modelId: string): string[] {
  const id = modelId.trim()
  if (!id) return [...selected]
  return [id, ...selected.filter((item) => item !== id)]
}

export function selectFilteredModels(selected: readonly string[], filteredIds: readonly string[]): string[] {
  return mergeUniqueModels(selected, filteredIds)
}

export function deselectFilteredModels(selected: readonly string[], filteredIds: readonly string[]): string[] {
  const drop = new Set(filteredIds)
  return selected.filter((id) => !drop.has(id))
}

/**
 * Pick a sensible default model to sit at index 0 from a fetched list.
 */
export function pickPreferredDefaultModel(fetchedIds: readonly string[]): string | undefined {
  if (fetchedIds.length === 0) return undefined
  for (const pattern of PREFERRED_DEFAULT_PATTERNS) {
    const hit = fetchedIds.find((id) => pattern.test(id))
    if (hit) return hit
  }
  return fetchedIds[0]
}

/**
 * Decide which models should be selected right after `/v1/models` succeeds:
 * - If the user has not explicitly configured real models yet (empty, or only legacy placeholder defaults),
 *   select ALL fetched models with the best candidate promoted to default (index 0), so a 69-model relay
 *   imports all 69 models instead of silently dropping 68.
 * - If the user already has a customized selection (e.g., editing an existing connection), preserve it.
 */
export function resolveInitialFetchedSelection(
  currentSelected: readonly string[],
  fetchedIds: readonly string[],
  placeholderModelIds: readonly string[] = [],
): string[] {
  const cleanFetched = mergeUniqueModels([], fetchedIds)
  if (cleanFetched.length === 0) return [...currentSelected]

  const placeholderSet = new Set(placeholderModelIds)
  const fetchedSet = new Set(cleanFetched)
  const hasMeaningfulSelection =
    currentSelected.length > 0 &&
    !currentSelected.every((id) => placeholderSet.has(id)) &&
    (currentSelected.some((id) => fetchedSet.has(id)) || currentSelected.length > 1)

  if (hasMeaningfulSelection) {
    return [...currentSelected]
  }

  const preferred = pickPreferredDefaultModel(cleanFetched)
  return preferred ? setDefaultCustomModel(cleanFetched, preferred) : cleanFetched
}
