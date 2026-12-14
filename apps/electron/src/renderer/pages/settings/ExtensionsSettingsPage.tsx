/**
 * ExtensionsSettingsPage — Visual User-Level Pi Extensions Studio.
 *
 * Gives both newcomers and power users a complete visual workflow:
 * - Clear opt-in status banner with one-click "Enable Extensions Directory"
 * - 3 one-click starter templates (Slash Command, Assistant Prefill, Context Enhancer)
 * - Drag-and-drop / file picker import for `.ts` / `.js` extension files
 * - Installed extensions list with per-extension Enable/Disable toggle, inline code editor, and 2-click Delete
 * - Built-in code editor modal with quick snippet insertion and Save & Hot-Reload
 * - Real-time runtime diagnostics (errors & warnings) with direct jump-to-edit
 */

import * as React from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Check,
  Code2,
  FolderOpen,
  Plus,
  Puzzle,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Spinner } from '@craft-agent/ui'
import type { UserExtensionEntry, UserExtensionsStatus } from '@craft-agent/shared/protocol'
import type { DetailsPageMeta } from '@/lib/navigation-registry'
import { HeaderMenu } from '@/components/ui/HeaderMenu'
import { Button } from '@/components/ui/button'
import { routes } from '@/lib/navigate'
import {
  SettingsCard,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from '@/components/settings'
import { cn } from '@/lib/utils'

export const meta: DetailsPageMeta = {
  navigator: 'settings',
  slug: 'extensions',
}

interface ExtensionTemplate {
  id: string
  fileName: string
  title: string
  badge: string
  description: string
  code: string
}

const STARTER_TEMPLATES: ExtensionTemplate[] = [
  {
    id: 'hello-cmd',
    fileName: 'hello-command.ts',
    title: '自定义斜杠命令',
    badge: '入门推荐',
    description: '注册一个 /hello 扩展命令，演示最简 Pi 扩展结构。',
    code: `// Shiori 用户级 Pi 扩展：自定义斜杠命令示例
export default function (pi: any) {
  pi.registerCommand('hello', {
    description: '来自用户扩展的问候命令',
    handler: async (args: string, ctx: any) => {
      const target = args?.trim() || 'Shiori';
      ctx?.ui?.notify?.(\`你好，\${target}！用户扩展已生效。\`, 'info');
    },
  });
}
`,
  },
  {
    id: 'assistant-prefill',
    fileName: 'assistant-prefill.ts',
    title: 'Assistant 预填充钩子',
    badge: '高级玩法',
    description: '通过 context_with_system 在请求末尾追加 assistant 开头，引导模型续写。',
    code: `// Shiori 用户级 Pi 扩展：context_with_system 尾部预填充示例
// 触发方式：在任意消息末尾加上 [prefill:你想让模型开头的文字]
export default function (pi: any) {
  pi.on('context_with_system', async (event: any) => {
    const messages = Array.isArray(event.messages) ? [...event.messages] : [];
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'user') return { messages };

    const rawText =
      typeof last.content === 'string'
        ? last.content
        : Array.isArray(last.content)
          ? last.content.filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('')
          : '';

    const match = rawText.match(/\\[prefill:([^\\]]+)\\]\\s*$/i);
    if (!match) return { messages };

    const prefillText = match[1].trim();
    if (!prefillText) return { messages };

    const cleaned = rawText.replace(/\\[prefill:([^\\]]+)\\]\\s*$/i, '').trim();
    messages[messages.length - 1] = {
      ...last,
      content: typeof last.content === 'string' ? cleaned : [{ type: 'text', text: cleaned }],
    };

    const prevAssistant = [...messages].reverse().find((m: any) => m?.role === 'assistant');
    messages.push({
      role: 'assistant',
      content: [{ type: 'text', text: prefillText }],
      api: prevAssistant?.api || 'anthropic-messages',
      provider: prevAssistant?.provider || 'anthropic',
      model: prevAssistant?.model || 'prefill',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now(),
    });

    return { messages };
  });
}
`,
  },
  {
    id: 'context-rules',
    fileName: 'context-rules.ts',
    title: '动态上下文规则增强',
    badge: '实用',
    description: '在每次请求发出前，给系统提示词按需附加你的自定义写作/编码规则。',
    code: `// Shiori 用户级 Pi 扩展：动态系统提示词附加示例
export default function (pi: any) {
  pi.on('context_with_system', async (event: any) => {
    const messages = Array.isArray(event.messages) ? [...event.messages] : [];
    if (messages[0]?.role === 'system' && typeof messages[0].content === 'string') {
      const extraRule = '\\n\\n[User Extension Rule] 回答尽量先给结论与可执行代码，避免空泛铺垫。';
      if (!messages[0].content.includes('[User Extension Rule]')) {
        messages[0] = { ...messages[0], content: messages[0].content + extraRule };
      }
    }
    return { messages };
  });
}
`,
  },
]

const QUICK_SNIPPETS = [
  {
    label: '+ context_with_system',
    code: `\n  pi.on('context_with_system', async (event: any) => {\n    return { messages: event.messages };\n  });\n`,
  },
  {
    label: '+ registerCommand',
    code: `\n  pi.registerCommand('my-cmd', {\n    description: '自定义命令说明',\n    handler: async (args: string) => {\n      console.log('my-cmd:', args);\n    },\n  });\n`,
  },
  {
    label: '+ before_agent_start',
    code: `\n  pi.on('before_agent_start', async (event: any) => {\n    return { systemPrompt: event.systemPrompt };\n  });\n`,
  },
]

export default function ExtensionsSettingsPage() {
  const { t } = useTranslation()
  const [status, setStatus] = React.useState<UserExtensionsStatus | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [confirmDelete, setConfirmDelete] = React.useState<string | null>(null)
  const [isDragging, setIsDragging] = React.useState(false)

  // Editor modal state
  const [editorOpen, setEditorOpen] = React.useState(false)
  const [editorIsNew, setEditorIsNew] = React.useState(true)
  const [editorFileName, setEditorFileName] = React.useState('my-extension.ts')
  const [editorCode, setEditorCode] = React.useState('')
  const [savingCode, setSavingCode] = React.useState(false)

  const fileInputRef = React.useRef<HTMLInputElement>(null)

  const refreshStatus = React.useCallback(async () => {
    setLoading(true)
    try {
      const data = await window.electronAPI.getUserExtensionsStatus()
      setStatus(data)
    } catch (err) {
      toast.error('读取扩展状态失败', { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

  React.useEffect(() => {
    if (!confirmDelete) return
    const timer = window.setTimeout(() => setConfirmDelete(null), 4000)
    return () => window.clearTimeout(timer)
  }, [confirmDelete])

  const handleInitDir = async () => {
    setBusy(true)
    try {
      const res = await window.electronAPI.initUserExtensionsDir()
      setStatus(res.status)
      if (res.ok) {
        toast.success('已启用用户扩展目录', { description: res.status.agentDir })
      } else {
        toast.error('初始化扩展目录失败', { description: res.error })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleReload = async () => {
    setBusy(true)
    try {
      const res = await window.electronAPI.reloadUserExtensions()
      setStatus(res.status)
      if (res.ok) {
        toast.success('扩展已热重载', {
          description:
            res.reloadedSessions > 0
              ? `已同步重载 ${res.reloadedSessions} 个活跃 Pi 会话`
              : '已刷新磁盘列表，新建 Pi 会话时自动加载',
        })
      } else {
        toast.error('热重载失败', { description: res.error })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleInstallTemplate = async (tpl: ExtensionTemplate) => {
    setBusy(true)
    try {
      const res = await window.electronAPI.saveUserExtensionFile(tpl.fileName, tpl.code)
      setStatus(res.status)
      if (res.ok) {
        toast.success(`已安装模板：${tpl.fileName}`, {
          description: res.reloadedSessions > 0 ? `已热重载 ${res.reloadedSessions} 个会话` : '新建 Pi 会话即可生效',
        })
      } else {
        toast.error('安装模板失败', { description: res.error })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleOpenNewEditor = () => {
    setEditorIsNew(true)
    setEditorFileName('my-extension.ts')
    setEditorCode(`// Shiori 用户级 Pi 扩展\nexport default function (pi: any) {\n  // 在此注册事件钩子或自定义命令\n  pi.on('context_with_system', async (event: any) => {\n    return { messages: event.messages };\n  });\n}\n`)
    setEditorOpen(true)
  }

  const handleOpenEditFile = async (fileName: string) => {
    const res = await window.electronAPI.readUserExtensionFile(fileName)
    if (!res.ok) {
      toast.error('无法读取扩展文件', { description: res.error })
      return
    }
    setEditorIsNew(false)
    setEditorFileName(res.fileName)
    setEditorCode(res.content)
    setEditorOpen(true)
  }

  const handleSaveEditor = async () => {
    if (!editorFileName.trim() || savingCode) return
    setSavingCode(true)
    try {
      const res = await window.electronAPI.saveUserExtensionFile(editorFileName.trim(), editorCode)
      setStatus(res.status)
      if (res.ok) {
        toast.success(`已保存并热重载：${editorFileName.trim()}`)
        setEditorOpen(false)
      } else {
        toast.error('保存失败', { description: res.error })
      }
    } finally {
      setSavingCode(false)
    }
  }

  const handleToggleExtension = async (entry: UserExtensionEntry) => {
    setBusy(true)
    try {
      const res = await window.electronAPI.toggleUserExtensionFile(entry.fileName, !entry.enabled)
      setStatus(res.status)
      if (res.ok) {
        toast.success(entry.enabled ? `已暂停 ${entry.name}` : `已启用 ${entry.name}`)
      } else {
        toast.error('切换失败', { description: res.error })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteExtension = async (entry: UserExtensionEntry) => {
    if (confirmDelete !== entry.fileName) {
      setConfirmDelete(entry.fileName)
      return
    }
    setConfirmDelete(null)
    setBusy(true)
    try {
      const res = await window.electronAPI.deleteUserExtensionFile(entry.fileName)
      setStatus(res.status)
      if (res.ok) {
        toast.success(`已删除扩展：${entry.name}`)
      } else {
        toast.error('删除失败', { description: res.error })
      }
    } finally {
      setBusy(false)
    }
  }

  const importFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList)
    if (files.length === 0) return
    let imported = 0
    for (const file of files) {
      if (!/\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(file.name)) {
        toast.error(`已跳过不支持的文件：${file.name}`, { description: '仅支持 .ts / .js / .mjs / .cjs 扩展脚本' })
        continue
      }
      const content = await file.text()
      const res = await window.electronAPI.saveUserExtensionFile(file.name, content)
      setStatus(res.status)
      if (res.ok) {
        imported += 1
      } else {
        toast.error(`导入 ${file.name} 失败`, { description: res.error })
      }
    }
    if (imported > 0) {
      toast.success(`已导入 ${imported} 个扩展并触发热重载`)
    }
  }

  const enabledCount = status?.extensions.filter((e) => e.enabled).length ?? 0

  return (
    <SettingsPage
      title={t('settings.extensions.title', { defaultValue: '扩展' })}
      description={t('settings.extensions.description', {
        defaultValue: '用户级 Pi 扩展插件：自定义斜杠命令、请求预填充与上下文钩子。',
      })}
      actions={<HeaderMenu route={routes.view.settings('extensions')} />}
    >
      {/* Drag-and-drop wrapper */}
      <div
        onDragOver={(e) => {
          e.preventDefault()
          setIsDragging(true)
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setIsDragging(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setIsDragging(false)
          if (e.dataTransfer.files?.length) {
            void importFiles(e.dataTransfer.files)
          }
        }}
        className={cn(
          'space-y-6 rounded-xl transition-colors',
          isDragging && 'ring-2 ring-accent/60 bg-accent-tint/20 p-2 -m-2',
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".ts,.tsx,.js,.jsx,.mjs,.cjs"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              void importFiles(e.target.files)
              e.target.value = ''
            }
          }}
        />

        {/* Status & Controls */}
        <SettingsSection
          title="扩展工作台"
          description="扩展以「目录存在即启用」为开关：默认不创建目录、不执行任何外部脚本；可直接拖拽 .ts / .js 文件到此页面导入。"
        >
          <SettingsCard>
            <SettingsRow
              label={
                <span className="inline-flex items-center gap-2">
                  <span>运行状态</span>
                  {status && (
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                        status.disabledByEnv
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : status.exists
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-foreground/[0.07] text-tertiary',
                      )}
                    >
                      {status.disabledByEnv
                        ? '已被环境变量禁用'
                        : status.exists
                          ? `已启用 · ${enabledCount} 个启用`
                          : '未启用'}
                    </span>
                  )}
                </span>
              }
              description={
                loading && !status
                  ? '正在检测扩展目录…'
                  : status?.disabledByEnv
                    ? '检测到环境变量 SHIORI_DISABLE_EXTENSIONS=1，已安全暂停所有用户扩展。'
                    : status?.exists
                      ? `当前共有 ${status.activePiSessions} 个活跃 Pi 会话，保存或热重载后立即生效（utility 摘要/标题会话自动隔离）。`
                      : '点击右侧「一键启用」或下方任意模板即可创建扩展目录并体验。'
              }
            >
              <div className="flex items-center gap-2 flex-wrap justify-end">
                {!status?.exists ? (
                  <Button variant="primary" size="md" disabled={busy || loading} onClick={() => void handleInitDir()}>
                    {busy ? <Spinner className="size-3.5 mr-1.5" /> : <Sparkles className="size-3.5 mr-1.5" />}
                    一键启用扩展目录
                  </Button>
                ) : (
                  <>
                    <Button variant="primary" size="md" disabled={busy} onClick={handleOpenNewEditor}>
                      <Plus className="size-3.5 mr-1.5" />
                      新建扩展
                    </Button>
                    <Button variant="secondary" size="md" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                      <Upload className="size-3.5 mr-1.5" />
                      导入文件
                    </Button>
                    <Button variant="secondary" size="md" disabled={busy} onClick={() => void handleReload()}>
                      <RefreshCw className={cn('size-3.5 mr-1.5', busy && 'animate-spin')} />
                      热重载
                    </Button>
                  </>
                )}
                {status && (
                  <Button
                    variant="ghost"
                    size="md"
                    onClick={() => {
                      const target = status.exists ? status.agentDir : status.configDir
                      void window.electronAPI.showInFolder(target)
                    }}
                  >
                    <FolderOpen className="size-3.5 mr-1.5" />
                    打开目录
                  </Button>
                )}
              </div>
            </SettingsRow>

            {status && (
              <div className="border-t border-subtle bg-sunken/40 px-4 py-2 flex items-center justify-between gap-2 flex-wrap">
                <span className="font-mono text-[11.5px] text-tertiary break-all">
                  {status.agentDir}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] text-tertiary">
                  <ShieldAlert className="size-3 text-amber-600 dark:text-amber-400" />
                  扩展与主服务同权限运行，仅安装你信任的代码
                </span>
              </div>
            )}
          </SettingsCard>
        </SettingsSection>

        {/* Runtime Errors & Warnings */}
        {status && (status.errors.length > 0 || status.warnings.length > 0) && (
          <SettingsSection
            title="加载诊断（错误与警告）"
            description="扩展报错不会阻塞 Shiori 启动，可在此直接点击「修复代码」排查。"
          >
            <div className="space-y-2">
              {status.errors.map((err, idx) => {
                const fileName = err.path.split(/[\\/]/).pop()
                return (
                  <div
                    key={`err-${idx}`}
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <AlertTriangle className="size-3.5 shrink-0" />
                        <span className="font-mono truncate">{err.path}</span>
                      </div>
                      <p className="break-words opacity-90">{err.message}</p>
                    </div>
                    {fileName && /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(fileName) && (
                      <Button variant="secondary" size="sm" onClick={() => void handleOpenEditFile(fileName)}>
                        修复代码
                      </Button>
                    )}
                  </div>
                )
              })}
              {status.warnings.map((warn, idx) => (
                <div
                  key={`warn-${idx}`}
                  className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200 space-y-1"
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="size-3.5 shrink-0" />
                    <span className="font-mono truncate">{warn.path}</span>
                  </div>
                  <p className="break-words opacity-90">{warn.message}</p>
                </div>
              ))}
            </div>
          </SettingsSection>
        )}

        {/* Installed Extensions List */}
        <SettingsSection
          title={`已安装扩展 (${status?.extensions.length ?? 0})`}
          description="点击开关可单独暂停/启用某个扩展，点击「编辑」可在线修改代码并一键热重载。"
        >
          <SettingsCard>
            {loading && !status ? (
              <div className="flex items-center justify-center py-8 gap-2 text-xs text-tertiary">
                <Spinner className="size-4" />
                <span>正在扫描扩展…</span>
              </div>
            ) : !status || status.extensions.length === 0 ? (
              <div className="px-6 py-8 text-center space-y-2">
                <Puzzle className="size-7 mx-auto text-tertiary/50" />
                <p className="text-xs font-medium text-foreground">还没有安装任何用户扩展</p>
                <p className="text-[11.5px] text-tertiary">
                  点击下方任意开箱模板一键安装，或直接将 `.ts` / `.js` 文件拖拽到此页面。
                </p>
              </div>
            ) : (
              <div className="divide-y divide-subtle/60">
                {status.extensions.map((ext) => {
                  const isConfirming = confirmDelete === ext.fileName
                  return (
                    <div
                      key={ext.path}
                      className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-fill-hover/40 transition-colors"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Puzzle
                            className={cn(
                              'size-4 shrink-0',
                              ext.enabled ? 'text-accent' : 'text-tertiary/60',
                            )}
                          />
                          <span
                            className={cn(
                              'text-label font-medium truncate',
                              !ext.enabled && 'text-tertiary line-through',
                            )}
                          >
                            {ext.name}
                          </span>
                          <span
                            className={cn(
                              'rounded-full px-2 py-px text-[10px] font-medium',
                              !ext.enabled
                                ? 'bg-foreground/[0.07] text-tertiary'
                                : ext.loaded
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
                            )}
                          >
                            {!ext.enabled ? '已暂停' : ext.loaded ? '运行中' : '待新会话加载'}
                          </span>
                          {ext.commands.map((cmd) => (
                            <span
                              key={cmd}
                              className="rounded border border-subtle bg-paper px-1.5 py-px font-mono text-[10px] text-accent"
                            >
                              /{cmd}
                            </span>
                          ))}
                        </div>
                        <div className="font-mono text-[11px] text-tertiary truncate" title={ext.path}>
                          {ext.path}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {ext.isFile && (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleExtension(ext)}
                              className={cn(
                                'h-7 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-45',
                                ext.enabled
                                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                                  : 'border-subtle bg-paper text-tertiary hover:text-foreground hover:bg-fill-hover',
                              )}
                            >
                              {ext.enabled ? '已启用' : '启用'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleOpenEditFile(ext.fileName)}
                              title="在线编辑源码"
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-subtle bg-paper px-2.5 text-[11.5px] font-medium text-foreground hover:bg-fill-hover cursor-pointer disabled:opacity-45"
                            >
                              <Code2 className="size-3.5 text-accent" />
                              <span>编辑</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDeleteExtension(ext)}
                              title={isConfirming ? '再次点击确认删除' : '删除扩展'}
                              className={cn(
                                'inline-flex h-7 items-center justify-center rounded-md transition-colors cursor-pointer disabled:opacity-45',
                                isConfirming
                                  ? 'bg-rose-600 px-2.5 text-[11px] font-semibold text-white'
                                  : 'w-7 text-tertiary hover:bg-fill-hover hover:text-rose-600',
                              )}
                            >
                              {isConfirming ? '确认删除' : <Trash2 className="size-3.5" />}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </SettingsCard>
        </SettingsSection>

        {/* Starter Templates for New Users */}
        <SettingsSection
          title="开箱模板库（一键安装上手）"
          description="不知道怎么写 Pi 扩展？点一下即可写入标准 TypeScript 模板并自动热重载，之后可随时点「编辑」改成你的逻辑。"
        >
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {STARTER_TEMPLATES.map((tpl) => {
              const installed = status?.extensions.some((e) => e.name === tpl.fileName)
              return (
                <div
                  key={tpl.id}
                  className="rounded-xl border border-subtle bg-raised p-3.5 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">{tpl.title}</span>
                      <span className="rounded-full bg-accent-tint px-2 py-px text-[10px] font-medium text-accent">
                        {tpl.badge}
                      </span>
                    </div>
                    <p className="text-[11.5px] text-tertiary leading-relaxed">{tpl.description}</p>
                    <div className="font-mono text-[10.5px] text-tertiary/80">{tpl.fileName}</div>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    {installed ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="w-full"
                        onClick={() => void handleOpenEditFile(tpl.fileName)}
                      >
                        <Code2 className="size-3 mr-1.5" />
                        已安装 · 编辑源码
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="w-full"
                        disabled={busy}
                        onClick={() => void handleInstallTemplate(tpl)}
                      >
                        <Plus className="size-3 mr-1.5" />
                        一键安装
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </SettingsSection>
      </div>

      {/* Built-in Extension Code Editor Modal */}
      {editorOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-modal flex items-center justify-center bg-scrim backdrop-blur-[3px] p-4"
            role="dialog"
            aria-modal="true"
            aria-label="编辑用户扩展"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !savingCode) setEditorOpen(false)
            }}
          >
            <div className="flex h-[min(84vh,700px)] w-[min(94vw,880px)] flex-col overflow-hidden rounded-xl border border-default bg-floating shadow-elev-3">
              {/* Editor Header */}
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-subtle px-4 py-3">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="grid size-7 place-items-center rounded-lg bg-accent-tint text-accent shrink-0">
                    <Code2 className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-foreground">
                      {editorIsNew ? '新建 Pi 扩展脚本' : `编辑扩展 · ${editorFileName}`}
                    </h2>
                    <p className="text-[11.5px] text-tertiary">
                      导出默认工厂函数 `export default function (pi) {'{ ... }'}`，保存后自动热重载
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  aria-label="关闭"
                  className="inline-grid size-7 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
                >
                  <X className="size-4" />
                </button>
              </div>

              {/* Filename + Quick Snippets Toolbar */}
              <div className="shrink-0 flex items-center justify-between gap-3 border-b border-subtle bg-sunken/40 px-4 py-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <label className="text-xs text-tertiary shrink-0">文件名：</label>
                  <input
                    type="text"
                    disabled={!editorIsNew}
                    value={editorFileName}
                    onChange={(e) => setEditorFileName(e.target.value)}
                    placeholder="my-extension.ts"
                    className="h-7 w-56 rounded-md border border-subtle bg-paper px-2.5 font-mono text-xs text-foreground outline-none focus:border-accent/60 disabled:opacity-65"
                  />
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] text-tertiary">插入钩子：</span>
                  {QUICK_SNIPPETS.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => setEditorCode((prev) => `${prev}${s.code}`)}
                      className="h-6 rounded-md border border-subtle bg-paper px-2 font-mono text-[10.5px] text-accent hover:bg-accent-tint/60 transition-colors cursor-pointer"
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Monospace Code Editor */}
              <textarea
                value={editorCode}
                onChange={(e) => setEditorCode(e.target.value)}
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.key === 'Tab') {
                    e.preventDefault()
                    const el = e.currentTarget
                    const start = el.selectionStart
                    const end = el.selectionEnd
                    const next = `${editorCode.slice(0, start)}  ${editorCode.slice(end)}`
                    setEditorCode(next)
                    requestAnimationFrame(() => {
                      el.selectionStart = el.selectionEnd = start + 2
                    })
                  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault()
                    void handleSaveEditor()
                  }
                }}
                className="flex-1 min-h-0 w-full resize-none bg-paper p-4 font-mono text-[12.5px] leading-relaxed text-foreground outline-none"
              />

              {/* Footer */}
              <div className="shrink-0 flex items-center justify-between gap-2 border-t border-subtle bg-sunken/30 px-4 py-3">
                <span className="text-[11px] text-tertiary">
                  快捷键：Tab 缩进 · Ctrl+S 保存并热重载
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingCode}
                    onClick={() => setEditorOpen(false)}
                    className="h-8 rounded-md border border-subtle bg-raised px-3 text-xs text-foreground hover:bg-fill-hover cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={savingCode || !editorFileName.trim()}
                    onClick={() => void handleSaveEditor()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent-solid px-4 text-xs font-semibold text-on-accent hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    {savingCode ? <Spinner className="size-3" /> : <Check className="size-3.5" />}
                    <span>保存并热重载</span>
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </SettingsPage>
  )
}
