import { describe, expect, it } from 'bun:test'
import {
  filterPalettePages,
  formatPaletteQuoteForDraft,
  splitSnippetHighlight,
} from '../command-palette-helpers'

describe('command-palette full-text search helpers', () => {
  it('splits snippet into case-insensitive highlighted segments', () => {
    const segs = splitSnippetHighlight('Fixed Cloudflare 522 relay timeout in cloudflare worker', 'cloudflare')
    expect(segs).toEqual([
      { text: 'Fixed ', match: false },
      { text: 'Cloudflare', match: true },
      { text: ' 522 relay timeout in ', match: false },
      { text: 'cloudflare', match: true },
      { text: ' worker', match: false },
    ])
    expect(splitSnippetHighlight('Plain text', '')).toEqual([{ text: 'Plain text', match: false }])
  })

  it('filters workspace pages by name, slug, and description', () => {
    const pages = [
      { slug: 'api-budget', name: 'API Dashboard', description: 'Token usage monitor' },
      { slug: 'novel-outline', name: 'Story Board', description: 'Chapter notes' },
    ]
    expect(filterPalettePages(pages, 'token').map((p) => p.slug)).toEqual(['api-budget'])
    expect(filterPalettePages(pages, 'novel').map((p) => p.slug)).toEqual(['novel-outline'])
    expect(filterPalettePages(pages, '', 1)).toHaveLength(1)
  })

  it('formats a clean Markdown blockquote with source session title', () => {
    const quote = formatPaletteQuoteForDraft({
      sessionTitle: 'Cloudflare Debug',
      snippet: 'Set cacheRetention to streaming\nRestart worker',
    })
    expect(quote).toBe('> **[Cloudflare Debug]**\n> Set cacheRetention to streaming\n> Restart worker')
    expect(formatPaletteQuoteForDraft({ sessionTitle: 'Empty', snippet: '   ' })).toBe('')
  })
})
