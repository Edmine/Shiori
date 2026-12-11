import type { GitChangedFile } from '@craft-agent/shared/protocol'

export interface PaletteSessionCandidate {
  id: string
  title: string
  folderName?: string
  lastMessageAt?: number
  isProcessing?: boolean
  needsApproval?: boolean
  isSelected?: boolean
}

export function rankPaletteSessions<T extends PaletteSessionCandidate>(
  sessions: readonly T[],
  limit = 20,
): T[] {
  return [...sessions]
    .sort((first, second) => {
      const firstPriority = first.needsApproval ? 2 : first.isProcessing ? 1 : 0
      const secondPriority = second.needsApproval ? 2 : second.isProcessing ? 1 : 0
      if (firstPriority !== secondPriority) return secondPriority - firstPriority
      return (second.lastMessageAt ?? 0) - (first.lastMessageAt ?? 0)
    })
    .slice(0, limit)
}

export function appendFileMentionToDraft(currentDraft: string, relativePath: string): string {
  const normalizedPath = relativePath.trim().replace(/\\/g, '/')
  if (!normalizedPath) return currentDraft

  const mentionToken = `@${normalizedPath}`
  const trimmed = currentDraft.trimEnd()
  if (!trimmed) return `${mentionToken} `

  if (trimmed.endsWith(mentionToken)) {
    return `${trimmed} `
  }

  return `${trimmed} ${mentionToken} `
}

export function filterGitChangedFiles(
  files: readonly GitChangedFile[],
  query: string,
): GitChangedFile[] {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return [...files]

  return files.filter((file) => {
    const pathMatch = file.path.toLowerCase().includes(normalizedQuery)
    const oldPathMatch = file.oldPath ? file.oldPath.toLowerCase().includes(normalizedQuery) : false
    return pathMatch || oldPathMatch
  })
}

export interface PalettePageCandidate {
  slug: string
  name: string
  description?: string
}

export function filterPalettePages<T extends PalettePageCandidate>(
  pages: readonly T[],
  query: string,
  limit = 8,
): T[] {
  const q = query.trim().toLowerCase()
  const matched = q
    ? pages.filter((p) =>
        p.name.toLowerCase().includes(q) ||
        p.slug.toLowerCase().includes(q) ||
        (p.description?.toLowerCase().includes(q) ?? false),
      )
    : [...pages]
  return matched.slice(0, limit)
}

export interface HighlightSegment {
  text: string
  match: boolean
}

/**
 * Split a search snippet into plain + highlighted segments (case-insensitive).
 */
export function splitSnippetHighlight(snippet: string, query: string): HighlightSegment[] {
  const cleanSnippet = snippet.replace(/\s+/g, ' ').trim()
  const needle = query.trim()
  if (!cleanSnippet) return []
  if (!needle) return [{ text: cleanSnippet, match: false }]

  const lowerSnippet = cleanSnippet.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const segments: HighlightSegment[] = []
  let cursor = 0

  while (cursor < cleanSnippet.length) {
    const idx = lowerSnippet.indexOf(lowerNeedle, cursor)
    if (idx === -1) {
      segments.push({ text: cleanSnippet.slice(cursor), match: false })
      break
    }
    if (idx > cursor) {
      segments.push({ text: cleanSnippet.slice(cursor, idx), match: false })
    }
    segments.push({ text: cleanSnippet.slice(idx, idx + needle.length), match: true })
    cursor = idx + needle.length
  }

  return segments
}

/**
 * Format a matched historical snippet as a clean Markdown blockquote ready to
 * insert into the active session's composer.
 */
export function formatPaletteQuoteForDraft(params: {
  sessionTitle: string
  snippet: string
}): string {
  const title = params.sessionTitle.trim() || 'Earlier session'
  const cleaned = params.snippet.replace(/\r\n/g, '\n').trim()
  if (!cleaned) return ''
  const quotedLines = cleaned
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
  return `> **[${title}]**\n${quotedLines}`
}
