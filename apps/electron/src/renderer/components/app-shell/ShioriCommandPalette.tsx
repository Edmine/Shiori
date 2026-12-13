import * as React from 'react'
import { useTranslation } from 'react-i18next'
import {
  BarChart3,
  BookMarked,
  Brain,
  Check,
  Code2,
  DatabaseZap,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Hand,
  History,
  Keyboard,
  MessageSquareText,
  Moon,
  PanelLeft,
  Quote,
  Settings,
  SquarePen,
  Sun,
  TerminalSquare,
  Webhook,
  Zap,
} from 'lucide-react'
import { Spinner } from '@craft-agent/ui'
import { toast } from 'sonner'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command'
import { WorkspaceAvatar } from '@/components/ui/workspace-avatar'
import { useActionLabel } from '@/actions'
import { cn } from '@/lib/utils'
import {
  filterPalettePages,
  formatPaletteQuoteForDraft,
  rankPaletteSessions,
  splitSnippetHighlight,
  type PalettePageCandidate,
  type PaletteSessionCandidate,
} from './command-palette-helpers'
import type { SessionSearchResult, SettingsSubpage, Workspace } from '../../../shared/types'

export const SHIORI_TOGGLE_RIGHT_PANEL_EVENT = 'shiori:toggle-right-panel'
export const SHIORI_INSERT_DRAFT_TEXT_EVENT = 'shiori:insert-draft-text'

export interface ShioriCommandPaletteProps {
  open: boolean
  openedWithKeyboard: boolean
  onOpenChange: (open: boolean) => void
  sessions: PaletteSessionCandidate[]
  workspaces: Workspace[]
  activeWorkspaceId: string | null
  activeSessionId?: string | null
  hasActiveSession: boolean
  isDark: boolean
  onNewChat: () => void
  onSelectSession: (sessionId: string) => void
  onOpenPage?: (slug: string) => void
  onSelectWorkspace: (workspaceId: string) => void | Promise<void>
  onToggleTheme: () => void
  onToggleSidebar: () => void
  onOpenSettings: (subpage?: SettingsSubpage) => void
  onOpenSources: () => void
  onOpenSkills: () => void
  onOpenAutomations: () => void
  onOpenKeyboardShortcuts: () => void
}

export function dispatchToggleRightPanel(tab: 'diff' | 'explorer' | 'files'): void {
  window.dispatchEvent(new CustomEvent<{ tab: 'diff' | 'explorer' | 'files' }>(SHIORI_TOGGLE_RIGHT_PANEL_EVENT, {
    detail: { tab },
  }))
}

export function dispatchInsertDraftText(sessionId: string, text: string): void {
  window.dispatchEvent(new CustomEvent<{ sessionId: string; text: string }>(SHIORI_INSERT_DRAFT_TEXT_EVENT, {
    detail: { sessionId, text },
  }))
}

export function ShioriCommandPalette({
  open,
  openedWithKeyboard,
  onOpenChange,
  sessions,
  workspaces,
  activeWorkspaceId,
  activeSessionId,
  hasActiveSession,
  isDark,
  onNewChat,
  onSelectSession,
  onOpenPage,
  onSelectWorkspace,
  onToggleTheme,
  onToggleSidebar,
  onOpenSettings,
  onOpenSources,
  onOpenSkills,
  onOpenAutomations,
  onOpenKeyboardShortcuts,
}: ShioriCommandPaletteProps) {
  const { t } = useTranslation()
  const [searchQuery, setSearchQuery] = React.useState('')
  const [contentResults, setContentResults] = React.useState<SessionSearchResult[]>([])
  const [isSearchingContent, setIsSearchingContent] = React.useState(false)
  const [workspacePages, setWorkspacePages] = React.useState<PalettePageCandidate[]>([])
  const searchSeqRef = React.useRef(0)

  const newChatHotkey = useActionLabel('app.newChat').hotkey
  const diffHotkey = useActionLabel('view.toggleDiffDrawer').hotkey
  const toggleThemeHotkey = useActionLabel('app.toggleTheme').hotkey
  const toggleSidebarHotkey = useActionLabel('view.toggleSidebar').hotkey
  const settingsHotkey = useActionLabel('app.settings').hotkey
  const shortcutsHotkey = useActionLabel('app.keyboardShortcuts').hotkey

  const sessionTitleById = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const item of sessions) {
      map.set(item.id, item.title)
    }
    return map
  }, [sessions])

  // Reset transient query when palette opens/closes and refresh workspace pages list
  React.useEffect(() => {
    if (!open) {
      setSearchQuery('')
      setContentResults([])
      setIsSearchingContent(false)
      return
    }
    if (!activeWorkspaceId) {
      setWorkspacePages([])
      return
    }
    let cancelled = false
    window.electronAPI?.getPages?.(activeWorkspaceId)
      .then((loaded) => {
        if (cancelled || !Array.isArray(loaded)) return
        setWorkspacePages(
          loaded.map((p) => ({
            slug: p.config.slug,
            name: p.config.name,
            description: p.config.description,
          })),
        )
      })
      .catch(() => {
        if (!cancelled) setWorkspacePages([])
      })
    return () => {
      cancelled = true
    }
  }, [open, activeWorkspaceId])

  // Debounced ripgrep full-text search across all workspace session transcripts
  React.useEffect(() => {
    const trimmed = searchQuery.trim()
    if (!open || !activeWorkspaceId || trimmed.length < 2) {
      setContentResults([])
      setIsSearchingContent(false)
      return
    }

    const seq = ++searchSeqRef.current
    setIsSearchingContent(true)
    const timer = window.setTimeout(() => {
      const searchId = `pal-${seq}-${Date.now().toString(36)}`
      window.electronAPI?.searchSessionContent?.(activeWorkspaceId, trimmed, searchId)
        .then((results) => {
          if (searchSeqRef.current !== seq) return
          setContentResults(Array.isArray(results) ? results.slice(0, 12) : [])
        })
        .catch(() => {
          if (searchSeqRef.current === seq) setContentResults([])
        })
        .finally(() => {
          if (searchSeqRef.current === seq) setIsSearchingContent(false)
        })
    }, 160)

    return () => {
      window.clearTimeout(timer)
    }
  }, [open, activeWorkspaceId, searchQuery])

  const rankedSessions = React.useMemo(
    () => rankPaletteSessions(sessions, 16),
    [sessions],
  )

  const matchedPages = React.useMemo(
    () => filterPalettePages(workspacePages, searchQuery, 8),
    [workspacePages, searchQuery],
  )

  const runAndClose = React.useCallback(
    (action: () => void) => {
      onOpenChange(false)
      action()
    },
    [onOpenChange],
  )

  const handleQuoteSnippet = React.useCallback(
    (sessionId: string, snippet: string) => {
      if (!activeSessionId) return
      const sessionTitle = sessionTitleById.get(sessionId) ?? sessionId
      const formatted = formatPaletteQuoteForDraft({ sessionTitle, snippet })
      if (!formatted) return
      onOpenChange(false)
      dispatchInsertDraftText(activeSessionId, formatted)
      toast.success(t('commandPalette.quotedToDraft', '已引用到当前输入框'))
    },
    [activeSessionId, sessionTitleById, onOpenChange, t],
  )

  const settingsDestinations = React.useMemo(
    () => [
      { id: 'ai' as const, label: t('settings.ai.title'), keywords: 'ai model api magpie 模型' },
      { id: 'workspace' as const, label: t('settings.workspace.title'), keywords: 'workspace 工作区 默认项目目录' },
      { id: 'appearance' as const, label: t('settings.appearance.title'), keywords: 'appearance theme 主题 外观' },
      { id: 'permissions' as const, label: t('settings.permissions.title'), keywords: 'permissions 权限' },
      { id: 'shortcuts' as const, label: t('settings.shortcuts.title'), keywords: 'shortcuts hotkeys 快捷键' },
      { id: 'app' as const, label: t('settings.app.title'), keywords: 'app notifications 应用 代理' },
    ],
    [t],
  )

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      openedWithKeyboard={openedWithKeyboard}
      title={t('commandPalette.title', { defaultValue: '命令面板' })}
    >
      <CommandInput
        value={searchQuery}
        onValueChange={setSearchQuery}
        placeholder={t('commandPalette.placeholderFullText', {
          defaultValue: '搜索全部历史对话正文、Pages、会话、设置或操作…',
        })}
      />
      <CommandList className="max-h-[420px]">
        <CommandEmpty>
          {isSearchingContent
            ? t('commandPalette.searchingMessages', { defaultValue: '正在全文检索历史对话…' })
            : t('commandPalette.empty', { defaultValue: '没有找到匹配项' })}
        </CommandEmpty>

        {searchQuery.trim().length >= 2 && (isSearchingContent || contentResults.length > 0) && (
          <>
            <CommandGroup
              heading={
                isSearchingContent
                  ? t('commandPalette.searchingMessages', { defaultValue: '正在全文检索历史对话…' })
                  : t('commandPalette.groupMessageMatches', { defaultValue: '历史对话正文命中' })
              }
            >
              {contentResults.map((result) => {
                const title = sessionTitleById.get(result.sessionId) ?? result.sessionId
                const firstSnippet = result.matches[0]?.snippet ?? ''
                const segments = splitSnippetHighlight(firstSnippet, searchQuery)
                return (
                  <CommandItem
                    key={`msg-hit-${result.sessionId}`}
                    value={`msg-hit-${result.sessionId} ${title}`}
                    keywords={[searchQuery, title, firstSnippet]}
                    onSelect={() => runAndClose(() => onSelectSession(result.sessionId))}
                    className="items-start py-2"
                  >
                    <MessageSquareText className="mt-0.5 size-4 shrink-0 text-accent" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-foreground">{title}</span>
                        <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 py-0.25 text-[10px] tabular-nums text-tertiary">
                          {t('commandPalette.matchCount', { count: result.matchCount, defaultValue: `${result.matchCount} 处` })}
                        </span>
                      </div>
                      {segments.length > 0 && (
                        <div className="line-clamp-2 text-[12px] leading-snug text-tertiary">
                          {segments.map((seg, idx) =>
                            seg.match ? (
                              <mark
                                key={idx}
                                className="rounded-[2px] bg-accent-tint px-0.5 font-medium text-accent-text"
                              >
                                {seg.text}
                              </mark>
                            ) : (
                              <React.Fragment key={idx}>{seg.text}</React.Fragment>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                    {hasActiveSession && activeSessionId && firstSnippet && (
                      <button
                        type="button"
                        title={t('commandPalette.quoteToCurrentChat', '引用片段到当前对话')}
                        aria-label={t('commandPalette.quoteToCurrentChat', '引用片段到当前对话')}
                        onClick={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          handleQuoteSnippet(result.sessionId, firstSnippet)
                        }}
                        className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md border border-foreground/10 px-1.5 py-0.5 text-[11px] text-secondary transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                      >
                        <Quote className="size-3" />
                        <span>{t('commandPalette.quoteAction', '引用')}</span>
                      </button>
                    )}
                  </CommandItem>
                )
              })}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        {onOpenPage && matchedPages.length > 0 && (
          <>
            <CommandGroup heading={t('commandPalette.groupPages', { defaultValue: '持久 Pages' })}>
              {matchedPages.map((page) => (
                <CommandItem
                  key={`page-${page.slug}`}
                  value={`page ${page.name} ${page.description ?? ''} ${page.slug}`}
                  onSelect={() => runAndClose(() => onOpenPage(page.slug))}
                >
                  <FileCode2 className="size-4 shrink-0 text-accent" />
                  <span className="truncate font-medium">{page.name}</span>
                  {page.description && (
                    <span className="ml-2 min-w-0 flex-1 truncate text-[12px] text-tertiary">
                      {page.description}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        <CommandGroup heading={t('commandPalette.groupActions', { defaultValue: '快速操作' })}>
          <CommandItem
            value={`new chat session 新建会话 ${t('session.newSession')}`}
            onSelect={() => runAndClose(onNewChat)}
          >
            <SquarePen className="size-4 text-accent" />
            <span>{t('session.newSession')}</span>
            {newChatHotkey && <CommandShortcut>{newChatHotkey}</CommandShortcut>}
          </CommandItem>

          {hasActiveSession && (
            <>
              <CommandItem
                value={`git diff code changes 代码改动 ${t('commandPalette.openDiff', { defaultValue: '查看代码改动' })}`}
                onSelect={() => runAndClose(() => dispatchToggleRightPanel('diff'))}
              >
                <GitBranch className="size-4 text-accent" />
                <span>{t('commandPalette.openDiff', { defaultValue: '查看代码改动' })}</span>
                {diffHotkey && <CommandShortcut>{diffHotkey}</CommandShortcut>}
              </CommandItem>

              <CommandItem
                value="project explorer code tree 文件树 项目代码 快捷脚本"
                onSelect={() => runAndClose(() => dispatchToggleRightPanel('explorer'))}
              >
                <Code2 className="size-4 text-accent" />
                <span>{t('explorer.drawerTitle', { defaultValue: '项目代码' })}</span>
              </CommandItem>

              <CommandItem
                value={`session files 会话文件 ${t('commandPalette.openFiles', { defaultValue: '查看会话文件' })}`}
                onSelect={() => runAndClose(() => dispatchToggleRightPanel('files'))}
              >
                <FolderOpen className="size-4" />
                <span>{t('commandPalette.openFiles', { defaultValue: '查看会话文件' })}</span>
              </CommandItem>

              <CommandItem
                value="checkpoint rewind timeline 快照 回滚 /rewind"
                onSelect={() =>
                  runAndClose(() =>
                    window.dispatchEvent(new CustomEvent('shiori:open-rewind', { detail: { sessionId: activeSessionId } })),
                  )
                }
              >
                <History className="size-4 text-accent" />
                <span>{t('checkpoint.dialogTitle', { defaultValue: 'Checkpoint & Rewind 时间线' })}</span>
                <CommandShortcut>/rewind</CommandShortcut>
              </CommandItem>

              <CommandItem
                value="terminal shell console 终端 /terminal"
                onSelect={() =>
                  runAndClose(() =>
                    window.dispatchEvent(new CustomEvent('shiori:toggle-terminal', { detail: { sessionId: activeSessionId } })),
                  )
                }
              >
                <TerminalSquare className="size-4 text-accent" />
                <span>{t('terminal.headerTooltip', { defaultValue: '内置终端 (Ctrl+`)' })}</span>
                <CommandShortcut>Ctrl+`</CommandShortcut>
              </CommandItem>

              <CommandItem
                value="memory center MEMORY.md 分层记忆中心 个人偏好 /memory"
                onSelect={() =>
                  runAndClose(() =>
                    window.dispatchEvent(new CustomEvent('shiori:open-memory', { detail: { sessionId: activeSessionId } })),
                  )
                }
              >
                <Brain className="size-4 text-accent" />
                <span>分层记忆中心 (Memory Center)</span>
                <CommandShortcut>/memory</CommandShortcut>
              </CommandItem>

              <CommandItem
                value="cost cache telemetry usage dashboard 用量 成本 缓存 仪表盘 /cost"
                onSelect={() =>
                  runAndClose(() =>
                    window.dispatchEvent(
                      new CustomEvent('shiori:open-telemetry', { detail: { sessionId: activeSessionId, tab: 'telemetry' } }),
                    ),
                  )
                }
              >
                <BarChart3 className="size-4 text-accent" />
                <span>成本与缓存仪表盘</span>
                <CommandShortcut>/cost</CommandShortcut>
              </CommandItem>

              <CommandItem
                value="hooks studio automations 钩子 自动化 /hooks"
                onSelect={() =>
                  runAndClose(() =>
                    window.dispatchEvent(
                      new CustomEvent('shiori:open-telemetry', { detail: { sessionId: activeSessionId, tab: 'hooks' } }),
                    ),
                  )
                }
              >
                <Webhook className="size-4 text-accent" />
                <span>可视化 Hooks 工作室</span>
                <CommandShortcut>/hooks</CommandShortcut>
              </CommandItem>

              <CommandItem
                value="prompt library templates 模板库 /prompts"
                onSelect={() =>
                  runAndClose(() =>
                    window.dispatchEvent(new CustomEvent('shiori:open-prompts', { detail: { sessionId: activeSessionId } })),
                  )
                }
              >
                <BookMarked className="size-4 text-accent" />
                <span>Prompt 模板库</span>
                <CommandShortcut>/prompts</CommandShortcut>
              </CommandItem>

              <CommandItem
                value="export html report 导出 离线报告 /export-html"
                onSelect={() =>
                  runAndClose(() =>
                    window.dispatchEvent(
                      new CustomEvent('shiori:export-session', { detail: { sessionId: activeSessionId, format: 'html' } }),
                    ),
                  )
                }
              >
                <FileText className="size-4 text-accent" />
                <span>导出精美离线 HTML 报告</span>
                <CommandShortcut>/export-html</CommandShortcut>
              </CommandItem>
            </>
          )}

          <CommandItem
            value="theme dark light 切换主题 深色 浅色"
            onSelect={() => runAndClose(onToggleTheme)}
          >
            {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            <span>
              {isDark
                ? t('commandPalette.switchToLight', { defaultValue: '切换为浅色主题' })
                : t('commandPalette.switchToDark', { defaultValue: '切换为深色主题' })}
            </span>
            {toggleThemeHotkey && <CommandShortcut>{toggleThemeHotkey}</CommandShortcut>}
          </CommandItem>

          <CommandItem
            value="toggle sidebar 切换侧栏 收起侧栏"
            onSelect={() => runAndClose(onToggleSidebar)}
          >
            <PanelLeft className="size-4" />
            <span>{t('menu.toggleSidebar')}</span>
            {toggleSidebarHotkey && <CommandShortcut>{toggleSidebarHotkey}</CommandShortcut>}
          </CommandItem>

          <CommandItem
            value="settings preferences 设置"
            onSelect={() => runAndClose(() => onOpenSettings())}
          >
            <Settings className="size-4" />
            <span>{t('sidebar.settings')}</span>
            {settingsHotkey && <CommandShortcut>{settingsHotkey}</CommandShortcut>}
          </CommandItem>

          <CommandItem
            value="keyboard shortcuts 快捷键"
            onSelect={() => runAndClose(onOpenKeyboardShortcuts)}
          >
            <Keyboard className="size-4" />
            <span>{t('shortcuts.action.keyboardShortcuts')}</span>
            {shortcutsHotkey && <CommandShortcut>{shortcutsHotkey}</CommandShortcut>}
          </CommandItem>
        </CommandGroup>

        {rankedSessions.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading={t('commandPalette.groupSessions', { defaultValue: '最近会话' })}>
              {rankedSessions.map((sessionItem) => (
                <CommandItem
                  key={sessionItem.id}
                  value={`session ${sessionItem.title} ${sessionItem.folderName ?? ''} ${sessionItem.id}`}
                  onSelect={() => runAndClose(() => onSelectSession(sessionItem.id))}
                >
                  <span className="inline-grid size-4 shrink-0 place-items-center" aria-hidden="true">
                    {sessionItem.needsApproval ? (
                      <Hand className="size-3.5 text-amber-600 dark:text-amber-400" />
                    ) : sessionItem.isProcessing ? (
                      <Spinner className="text-[11px] text-accent" />
                    ) : (
                      <span
                        className={cn(
                          'size-1.5 rounded-full',
                          sessionItem.isSelected ? 'bg-accent-solid' : 'bg-foreground/25',
                        )}
                      />
                    )}
                  </span>
                  <span className={cn('flex-1 truncate', sessionItem.isSelected && 'font-medium')}>
                    {sessionItem.title}
                  </span>
                  {sessionItem.folderName && (
                    <span className="inline-flex max-w-[140px] shrink-0 items-center gap-1 rounded-md bg-black/[0.045] dark:bg-white/[0.08] px-1.5 py-0.5 text-[11px] text-tertiary">
                      <Folder className="size-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">{sessionItem.folderName}</span>
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {workspaces.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading={t('commandPalette.groupWorkspaces', { defaultValue: '切换工作区' })}>
              {workspaces.map((workspace) => {
                const isActive = workspace.id === activeWorkspaceId
                return (
                  <CommandItem
                    key={workspace.id}
                    value={`workspace 工作区 ${workspace.name} ${workspace.id}`}
                    onSelect={() => runAndClose(() => void onSelectWorkspace(workspace.id))}
                  >
                    <WorkspaceAvatar
                      workspaceId={workspace.id}
                      workspaceName={workspace.name}
                      className="size-4 rounded-[4px] text-[10px]"
                    />
                    <span className={cn('flex-1 truncate', isActive && 'font-medium')}>
                      {workspace.name}
                    </span>
                    {isActive && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-accent">
                        <Check className="size-3.5 text-accent" />
                        <span>{t('commandPalette.activeWorkspace', { defaultValue: '当前' })}</span>
                      </span>
                    )}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </>
        )}

        <CommandSeparator />
        <CommandGroup heading={t('commandPalette.groupSettings', { defaultValue: '跳转设置' })}>
          {settingsDestinations.map((dest) => (
            <CommandItem
              key={dest.id}
              value={`settings 设置 ${dest.label} ${dest.keywords}`}
              onSelect={() => runAndClose(() => onOpenSettings(dest.id))}
            >
              <Settings className="size-3.5" />
              <span>{dest.label}</span>
            </CommandItem>
          ))}
          <CommandItem
            value={`sources 数据源 ${t('sidebar.sources')}`}
            onSelect={() => runAndClose(onOpenSources)}
          >
            <DatabaseZap className="size-3.5" />
            <span>{t('sidebar.sources')}</span>
          </CommandItem>
          <CommandItem
            value={`skills 技能 ${t('sidebar.skills')}`}
            onSelect={() => runAndClose(onOpenSkills)}
          >
            <Zap className="size-3.5" />
            <span>{t('sidebar.skills')}</span>
          </CommandItem>
          <CommandItem
            value={`automations 自动化 ${t('sidebar.automations')}`}
            onSelect={() => runAndClose(onOpenAutomations)}
          >
            <Webhook className="size-3.5" />
            <span>{t('sidebar.automations')}</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  )
}
