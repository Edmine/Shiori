/**
 * Session Export Helpers — Markdown & Standalone Washi-styled Offline HTML Report.
 *
 * The HTML report is 100% self-contained (zero external CDN links), includes a
 * built-in light/dark theme toggle, clean typography, formatted code blocks,
 * and embeds any ```shiori-ui widgets as live sandboxed iframes.
 */

import type { Message } from '@craft-agent/core/types'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function sanitizeExportFilename(title: string): string {
  const cleaned = (title || 'shiori-session')
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 64)
  return cleaned || 'shiori-session'
}

export function buildSessionMarkdownExport(
  messages: Message[],
  title: string,
  meta?: { model?: string; exportedAt?: Date },
): string {
  const dateStr = (meta?.exportedAt ?? new Date()).toLocaleString()
  const lines: string[] = [
    `# ${title || 'Shiori Session'}`,
    '',
    `> Exported from **Shiori** · ${dateStr}${meta?.model ? ` · Model: \`${meta.model}\`` : ''}`,
    '',
  ]

  for (const msg of messages) {
    if (msg.hidden || msg.role === 'status') continue
    const heading =
      msg.role === 'user'
        ? '## User'
        : msg.role === 'assistant'
          ? '## Shiori'
          : msg.role === 'tool'
            ? `### Tool · ${msg.toolName || 'tool'}`
            : `## ${msg.role}`
    const body =
      msg.role === 'tool'
        ? (msg.toolResult ? `\`\`\`text\n${msg.toolResult.slice(0, 2000)}\n\`\`\`` : '')
        : (msg.content || '')
    if (!body.trim()) continue
    lines.push(heading, '', body, '')
  }

  return lines.join('\n')
}

/** Lightweight, safe Markdown-to-HTML renderer for offline report export. */
function renderMarkdownBodyToHtml(md: string): string {
  const blocks: string[] = []
  const fenceRegex = /```([a-zA-Z0-9_-]*)\s*\r?\n([\s\S]*?)```/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  const renderProse = (prose: string): string => {
    const lines = prose.split(/\r?\n/)
    const out: string[] = []
    let inList = false

    const formatInline = (line: string): string => {
      let s = escapeHtml(line)
      s = s.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>')
      return s
    }

    for (const rawLine of lines) {
      const trimmed = rawLine.trim()
      if (!trimmed) {
        if (inList) {
          out.push('</ul>')
          inList = false
        }
        continue
      }
      if (/^###\s+/.test(trimmed)) {
        if (inList) { out.push('</ul>'); inList = false }
        out.push(`<h4>${formatInline(trimmed.replace(/^###\s+/, ''))}</h4>`)
      } else if (/^##\s+/.test(trimmed)) {
        if (inList) { out.push('</ul>'); inList = false }
        out.push(`<h3>${formatInline(trimmed.replace(/^##\s+/, ''))}</h3>`)
      } else if (/^#\s+/.test(trimmed)) {
        if (inList) { out.push('</ul>'); inList = false }
        out.push(`<h2>${formatInline(trimmed.replace(/^#\s+/, ''))}</h2>`)
      } else if (/^[-*]\s+/.test(trimmed)) {
        if (!inList) { out.push('<ul>'); inList = true }
        out.push(`<li>${formatInline(trimmed.replace(/^[-*]\s+/, ''))}</li>`)
      } else if (/^---+$/.test(trimmed)) {
        if (inList) { out.push('</ul>'); inList = false }
        out.push('<hr />')
      } else {
        if (inList) { out.push('</ul>'); inList = false }
        out.push(`<p>${formatInline(trimmed)}</p>`)
      }
    }
    if (inList) out.push('</ul>')
    return out.join('\n')
  }

  while ((match = fenceRegex.exec(md)) !== null) {
    if (match.index > lastIndex) {
      blocks.push(renderProse(md.slice(lastIndex, match.index)))
    }
    const lang = (match[1] || '').toLowerCase()
    const code = match[2] || ''
    if (lang === 'shiori-ui' || lang === 'interactive-ui') {
      const titleMatch = code.match(/<!--\s*title\s*:\s*([^-\n][^>]*?)\s*-->/i)
      const widgetTitle = titleMatch?.[1]?.trim() || 'Interactive View'
      const cspAndVars = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none';" /><style>:root{--bg:#faf9f6;--surface:#f2f1ee;--fg:#1c1b18;--muted:#5d5c59;--border:rgba(28,27,24,0.11);--accent:#286b73;--accent-fg:#ffffff;--success:#348554;--info:#a46a00;--danger:#c4403b;}</style>`
      const hydrated = /<head(?:\s[^>]*)?>/i.test(code)
        ? code.replace(/(<head(?:\s[^>]*)?>)/i, `$1${cspAndVars}`)
        : `<!doctype html><html><head><meta charset="utf-8" />${cspAndVars}</head><body>${code}</body></html>`
      const safeSrcDoc = escapeHtml(hydrated)
      blocks.push(
        `<div class="widget-card"><div class="widget-bar">✦ ${escapeHtml(widgetTitle)}</div><iframe class="widget-frame" sandbox="allow-scripts allow-forms" srcdoc="${safeSrcDoc}"></iframe></div>`,
      )
    } else {
      blocks.push(
        `<pre class="code-block">${lang ? `<div class="code-lang">${escapeHtml(lang)}</div>` : ''}<code>${escapeHtml(code)}</code></pre>`,
      )
    }
    lastIndex = fenceRegex.lastIndex
  }

  if (lastIndex < md.length) {
    blocks.push(renderProse(md.slice(lastIndex)))
  }

  return blocks.join('\n')
}

export function buildSessionHtmlReport(
  messages: Message[],
  title: string,
  meta?: { model?: string; exportedAt?: Date; totalTokens?: number; costUsd?: number },
): string {
  const safeTitle = escapeHtml(title || 'Shiori Session Report')
  const exportedAt = (meta?.exportedAt ?? new Date()).toLocaleString()
  const visible = messages.filter((m) => !m.hidden && (m.role === 'user' || m.role === 'assistant') && m.content?.trim())

  const turnHtml = visible
    .map((m) => {
      const isUser = m.role === 'user'
      const badge = isUser ? 'USER' : 'SHIORI'
      const time = m.timestamp ? new Date(m.timestamp).toLocaleTimeString() : ''
      const body = isUser
        ? `<p class="user-text">${escapeHtml(m.content || '').replace(/\n/g, '<br />')}</p>`
        : renderMarkdownBodyToHtml(m.content || '')
      return `<article class="turn ${isUser ? 'turn-user' : 'turn-assistant'}">
        <header class="turn-head"><span class="role-badge">${badge}</span>${time ? `<time>${escapeHtml(time)}</time>` : ''}</header>
        <div class="turn-body">${body}</div>
      </article>`
    })
    .join('\n')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle} — Shiori Report</title>
<style>
  :root {
    --bg: #faf9f6; --surface: #f2f1ee; --paper: #ffffff; --fg: #1c1b18;
    --muted: #5d5c59; --border: rgba(28,27,24,0.11); --accent: #286b73;
  }
  [data-theme="dark"] {
    --bg: #181715; --surface: #22211e; --paper: #272622; --fg: #eceae4;
    --muted: #9e9b93; --border: rgba(236,234,228,0.12); --accent: #52a9b3;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    line-height: 1.65; padding: 32px 18px 64px;
  }
  .container { max-width: 840px; margin: 0 auto; }
  .doc-header {
    border-bottom: 1px solid var(--border); padding-bottom: 18px; margin-bottom: 28px;
    display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap;
  }
  .doc-header h1 { margin: 0; font-size: 24px; font-weight: 680; letter-spacing: -0.02em; }
  .meta { margin-top: 6px; font-size: 12.5px; color: var(--muted); display: flex; gap: 12px; flex-wrap: wrap; }
  .theme-btn {
    background: var(--surface); color: var(--fg); border: 1px solid var(--border);
    border-radius: 999px; padding: 6px 12px; font-size: 12px; cursor: pointer;
  }
  .turn { margin-bottom: 20px; border-radius: 12px; border: 1px solid var(--border); padding: 16px 20px; background: var(--paper); }
  .turn-user { background: var(--surface); }
  .turn-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; font-size: 11px; color: var(--muted); }
  .role-badge { font-weight: 700; letter-spacing: 0.08em; color: var(--accent); }
  .turn-body p { margin: 0 0 10px; }
  .turn-body p:last-child { margin-bottom: 0; }
  .turn-body h2, .turn-body h3, .turn-body h4 { margin: 14px 0 8px; font-weight: 650; }
  .turn-body ul { margin: 6px 0 12px; padding-left: 20px; }
  .turn-body li { margin: 3px 0; }
  .inline-code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.88em; background: var(--surface); padding: 1px 5px; border-radius: 4px; border: 1px solid var(--border);
  }
  .code-block {
    margin: 12px 0; padding: 12px 14px; border-radius: 8px; background: var(--surface);
    border: 1px solid var(--border); overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px; line-height: 1.5;
  }
  .code-lang { font-size: 10.5px; color: var(--muted); text-transform: uppercase; margin-bottom: 6px; }
  .widget-card { margin: 14px 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; background: var(--bg); }
  .widget-bar { padding: 8px 12px; font-size: 12px; font-weight: 600; color: var(--accent); background: var(--surface); border-bottom: 1px solid var(--border); }
  .widget-frame { display: block; width: 100%; height: 420px; border: 0; background: var(--bg); }
  hr { border: 0; border-top: 1px solid var(--border); margin: 14px 0; }
  .footer { margin-top: 36px; text-align: center; font-size: 12px; color: var(--muted); }
</style>
</head>
<body>
<div class="container">
  <header class="doc-header">
    <div>
      <h1>${safeTitle}</h1>
      <div class="meta">
        <span>导出时间：${escapeHtml(exportedAt)}</span>
        <span>消息数：${visible.length}</span>
        ${meta?.model ? `<span>模型：${escapeHtml(meta.model)}</span>` : ''}
        ${meta?.totalTokens ? `<span>Tokens：${meta.totalTokens.toLocaleString()}</span>` : ''}
      </div>
    </div>
    <button class="theme-btn" onclick="document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'">切换明/暗主题</button>
  </header>
  <main>
    ${turnHtml}
  </main>
  <footer class="footer">Generated offline by Shiori（栞）Desktop Studio</footer>
</div>
</body>
</html>`
}
