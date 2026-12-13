import { describe, expect, it } from 'bun:test'
import type { Message } from '@craft-agent/core/types'
import {
  buildSessionHtmlReport,
  buildSessionMarkdownExport,
  sanitizeExportFilename,
} from '../session-export'
import {
  extractTemplateVariables,
  renderPromptTemplate,
} from '../prompt-templates'

describe('session-export', () => {
  const sampleMessages: Message[] = [
    { id: '1', role: 'user', content: '帮我画一个 <script>alert(1)</script> 卡片', timestamp: 1700000000000 },
    {
      id: '2',
      role: 'assistant',
      content: '好的：\n\n```shiori-ui\n<!-- title: 纸墨卡片 -->\n<div>Hello</div>\n```',
      timestamp: 1700000005000,
    },
    { id: '3', role: 'status', content: 'Compacting...', timestamp: 1700000006000 },
  ]

  it('exports clean Markdown skipping status messages', () => {
    const md = buildSessionMarkdownExport(sampleMessages, '测试会话', { model: 'claude-opus-4-6' })
    expect(md).toContain('# 测试会话')
    expect(md).toContain('## User')
    expect(md).toContain('## Shiori')
    expect(md).not.toContain('Compacting...')
  })

  it('builds standalone HTML report escaping user HTML and embedding shiori-ui iframes', () => {
    const html = buildSessionHtmlReport(sampleMessages, '设计评审', { totalTokens: 12345 })
    expect(html).toContain('<!doctype html>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('✦ 纸墨卡片')
    expect(html).toContain('sandbox="allow-scripts allow-forms"')
    expect(sanitizeExportFilename('方案 A / v1:测试')).toBe('方案-A-v1-测试')
  })
})

describe('prompt-templates', () => {
  it('extracts unique {{variables}} in order and renders substitutions', () => {
    const body = '分析 {{file}} 的 {{issue}}，并再次核对 {{file}} 中的 {{边界}}。'
    expect(extractTemplateVariables(body)).toEqual(['file', 'issue', '边界'])

    const rendered = renderPromptTemplate(body, { file: 'auth.ts', issue: '竞态' })
    expect(rendered).toBe('分析 auth.ts 的 竞态，并再次核对 auth.ts 中的 {{边界}}。')
  })
})
