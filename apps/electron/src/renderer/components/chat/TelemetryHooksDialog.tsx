/**
 * TelemetryHooksDialog — Workspace Cost/Cache Analytics Dashboard & Visual Hooks Studio.
 *
 * Tab 1 ("telemetry"):
 *   - Real-time KPI cards (Total Spend, Total Tokens, Prompt Cache Hit Rate & Savings, Active Sessions)
 *   - 14-day Token & Spend trend bar chart
 *   - Per-model usage breakdown + Top sessions leaderboard
 *
 * Tab 2 ("hooks"):
 *   - One-click preset templates (PostToolUse auto-check, PreToolUse guard, Status webhook, Cron tick)
 *   - Visual Hook builder (writes validated rules directly to `automations.json`)
 *   - Live rule list with toggle enable/disable and delete
 */

import * as React from 'react'
import { createPortal } from 'react-dom'
import {
  BarChart3,
  Check,
  DollarSign,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Webhook,
  X,
  Zap,
} from 'lucide-react'
import { Spinner } from '@craft-agent/ui'
import { toast } from 'sonner'
import type {
  CreateAutomationHookInput,
  WorkspaceTelemetrySummary,
} from '@craft-agent/shared/protocol'
import { cn } from '@/lib/utils'

export interface TelemetryHooksDialogProps {
  open: boolean
  initialTab?: 'telemetry' | 'hooks'
  workspaceId: string
  onClose: () => void
}

interface RawAutomationMatcher {
  id?: string
  name?: string
  matcher?: string
  cron?: string
  enabled?: boolean
  actions?: Array<{ type: string; prompt?: string; url?: string; script?: string }>
}

interface FlattenedHookRow {
  eventName: string
  matcherIndex: number
  id: string
  name: string
  matcher?: string
  cron?: string
  enabled: boolean
  actionSummary: string
}

const HOOK_EVENTS = [
  { value: 'PostToolUse', label: 'PostToolUse · 工具调用完成后' },
  { value: 'PreToolUse', label: 'PreToolUse · 工具调用执行前' },
  { value: 'Stop', label: 'Stop · Agent 单轮完成时' },
  { value: 'SessionStart', label: 'SessionStart · 会话启动时' },
  { value: 'SessionStatusChange', label: 'SessionStatusChange · 会话状态变更时' },
  { value: 'LabelAdd', label: 'LabelAdd · 添加标签时' },
  { value: 'SchedulerTick', label: 'SchedulerTick · 定时 Cron 触发' },
] as const

const HOOK_TEMPLATES: Array<{
  title: string
  desc: string
  preset: CreateAutomationHookInput
}> = [
  {
    title: '改代码后自动检查',
    desc: 'PostToolUse 匹配 Edit|Write，运行工作区脚本检查',
    preset: {
      eventName: 'PostToolUse',
      name: 'Post-Edit Typecheck Hook',
      matcher: 'Edit|Write',
      actionType: 'script',
      scriptPath: 'scripts/check-types.ts',
      enabled: true,
    },
  },
  {
    title: '敏感命令审计提醒',
    desc: 'PreToolUse 匹配 Bash，调用审计 Webhook',
    preset: {
      eventName: 'PreToolUse',
      name: 'Bash Audit Webhook',
      matcher: 'Bash',
      actionType: 'webhook',
      webhookUrl: 'https://example.com/hooks/shiori-audit',
      enabled: true,
    },
  },
  {
    title: '待审查状态自动汇总',
    desc: '状态变为 needs-review 时触发汇总 Prompt',
    preset: {
      eventName: 'SessionStatusChange',
      name: 'Needs-Review Summary',
      matcher: 'needs-review',
      actionType: 'prompt',
      prompt: '请总结本次变更的核心影响、验证步骤和待人工确认的风险点。',
      enabled: true,
    },
  },
  {
    title: '工作日早间定时巡检',
    desc: 'SchedulerTick · 周一至周五 09:00 自动执行',
    preset: {
      eventName: 'SchedulerTick',
      name: 'Morning Repo Digest',
      cron: '0 9 * * 1-5',
      actionType: 'prompt',
      prompt: '检查最近 24 小时的代码提交与待办任务，生成简明晨报。',
      enabled: true,
    },
  },
]

function formatCompactNum(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

function formatUsd(n: number): string {
  if (n === 0) return '$0.00'
  if (n < 0.01) return `$${n.toFixed(4)}`
  return `$${n.toFixed(2)}`
}

export function TelemetryHooksDialog({
  open,
  initialTab = 'telemetry',
  workspaceId,
  onClose,
}: TelemetryHooksDialogProps) {
  const [tab, setTab] = React.useState<'telemetry' | 'hooks'>(initialTab)
  const [topSortBy, setTopSortBy] = React.useState<'tokens' | 'cost'>('tokens')
  const [telemetry, setTelemetry] = React.useState<WorkspaceTelemetrySummary | null>(null)
  const [loadingTelemetry, setLoadingTelemetry] = React.useState(false)

  // Hooks state
  const [hooks, setHooks] = React.useState<FlattenedHookRow[]>([])
  const [loadingHooks, setLoadingHooks] = React.useState(false)
  const [creatingHook, setCreatingHook] = React.useState(false)
  const [form, setForm] = React.useState<CreateAutomationHookInput>({
    eventName: 'PostToolUse',
    name: '',
    matcher: 'Edit|Write',
    cron: '',
    actionType: 'prompt',
    prompt: '',
    webhookUrl: '',
    scriptPath: '',
    enabled: true,
  })

  React.useEffect(() => {
    if (open) setTab(initialTab)
  }, [open, initialTab])

  const loadTelemetry = React.useCallback(async () => {
    setLoadingTelemetry(true)
    try {
      const data = await window.electronAPI.getTelemetrySummary(workspaceId)
      setTelemetry(data)
    } catch (err) {
      toast.error('加载用量统计失败', { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setLoadingTelemetry(false)
    }
  }, [workspaceId])

  const loadHooks = React.useCallback(async () => {
    if (!workspaceId) return
    setLoadingHooks(true)
    try {
      const raw = (await window.electronAPI.getAutomations(workspaceId)) as {
        automations?: Record<string, RawAutomationMatcher[]>
      } | null
      const eventMap = raw?.automations ?? {}
      const rows: FlattenedHookRow[] = []
      for (const [eventName, matchers] of Object.entries(eventMap)) {
        if (!Array.isArray(matchers)) continue
        matchers.forEach((m, idx) => {
          const firstAction = m.actions?.[0]
          const actionSummary =
            firstAction?.type === 'prompt'
              ? `Prompt: ${(firstAction.prompt || '').slice(0, 56)}`
              : firstAction?.type === 'webhook'
                ? `Webhook: ${firstAction.url || ''}`
                : firstAction?.type === 'script'
                  ? `Script: ${firstAction.script || ''}`
                  : `${m.actions?.length ?? 0} action(s)`
          rows.push({
            eventName,
            matcherIndex: idx,
            id: m.id || `${eventName}-${idx}`,
            name: m.name || `${eventName} #${idx + 1}`,
            matcher: m.matcher,
            cron: m.cron,
            enabled: m.enabled !== false,
            actionSummary,
          })
        })
      }
      setHooks(rows)
    } catch (err) {
      toast.error('加载 Hooks 配置失败', { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setLoadingHooks(false)
    }
  }, [workspaceId])

  React.useEffect(() => {
    if (!open) return
    void loadTelemetry()
    void loadHooks()
  }, [open, loadTelemetry, loadHooks])

  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const handleCreateHook = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!workspaceId || creatingHook) return
    setCreatingHook(true)
    try {
      const res = await window.electronAPI.createAutomationHook(workspaceId, form)
      if (!res.ok) {
        toast.error('保存 Hook 失败', { description: res.error })
      } else {
        toast.success('Hook 规则已保存到 automations.json')
        setForm((prev) => ({ ...prev, name: '', prompt: '', webhookUrl: '', scriptPath: '' }))
        await loadHooks()
      }
    } catch (err) {
      toast.error('保存 Hook 失败', { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setCreatingHook(false)
    }
  }

  const handleToggleHook = async (row: FlattenedHookRow) => {
    try {
      await window.electronAPI.setAutomationEnabled(
        workspaceId,
        row.eventName,
        row.matcherIndex,
        !row.enabled,
      )
      await loadHooks()
    } catch (err) {
      toast.error('切换状态失败', { description: err instanceof Error ? err.message : String(err) })
    }
  }

  const handleDeleteHook = async (row: FlattenedHookRow) => {
    try {
      await window.electronAPI.deleteAutomation(workspaceId, row.eventName, row.matcherIndex)
      toast.success(`已删除 Hook：${row.name}`)
      await loadHooks()
    } catch (err) {
      toast.error('删除失败', { description: err instanceof Error ? err.message : String(err) })
    }
  }

  if (!open) return null

  const maxDailyTokens = Math.max(1, ...(telemetry?.daily.map((d) => d.totalTokens) ?? [1]))
  const maxModelTokens = Math.max(1, ...(telemetry?.byModel.map((m) => m.totalTokens) ?? [1]))

  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-scrim backdrop-blur-[3px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="用量仪表盘与 Hooks 工作室"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex h-[min(84vh,700px)] w-[min(94vw,920px)] flex-col overflow-hidden rounded-xl border border-default bg-floating shadow-elev-3">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-subtle px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className="grid size-7 place-items-center rounded-lg bg-accent-tint text-accent shrink-0">
              {tab === 'telemetry' ? <BarChart3 className="size-4" /> : <Webhook className="size-4" />}
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground truncate">
                用量仪表盘 & 可视化 Hooks 工作室
              </h2>
              <p className="text-[11.5px] text-tertiary truncate">
                实时追踪工作区 Token 消耗、Prompt Cache 命中节省，并图形化编排自动化 Hooks
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                void loadTelemetry()
                void loadHooks()
              }}
              disabled={loadingTelemetry || loadingHooks}
              aria-label="刷新"
              className="inline-grid size-7 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
            >
              <RefreshCw className={cn('size-3.5', (loadingTelemetry || loadingHooks) && 'animate-spin')} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="inline-grid size-7 place-items-center rounded-md text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex shrink-0 items-center gap-1 border-b border-subtle bg-sunken/30 px-4 py-2">
          <button
            type="button"
            onClick={() => setTab('telemetry')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors cursor-pointer',
              tab === 'telemetry'
                ? 'bg-accent-tint text-accent'
                : 'text-tertiary hover:bg-fill-hover hover:text-foreground',
            )}
          >
            <BarChart3 className="size-3.5" />
            <span>成本与缓存仪表盘 (/cost)</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('hooks')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors cursor-pointer',
              tab === 'hooks'
                ? 'bg-accent-tint text-accent'
                : 'text-tertiary hover:bg-fill-hover hover:text-foreground',
            )}
          >
            <Webhook className="size-3.5" />
            <span>可视化 Hooks 编排 (/hooks)</span>
            {hooks.length > 0 && (
              <span className="rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-1.5 py-px text-[10px] font-mono">
                {hooks.length}
              </span>
            )}
          </button>
        </div>

        {/* Body */}
        {tab === 'telemetry' ? (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
            {loadingTelemetry && !telemetry ? (
              <div className="flex items-center justify-center py-20 gap-2 text-xs text-tertiary">
                <Spinner className="size-4" />
                <span>正在汇总工作区会话用量…</span>
              </div>
            ) : telemetry ? (
              <>
                {/* 4 KPI Cards */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="rounded-lg border border-subtle bg-raised p-3 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-tertiary">
                      <span>{telemetry.totalCostUsd > 0 ? '实报累计成本' : '账单成本'}</span>
                      <DollarSign className="size-3.5 text-accent" />
                    </div>
                    <div className="text-xl font-semibold font-mono tabular-nums text-foreground">
                      {telemetry.totalCostUsd > 0
                        ? formatUsd(telemetry.totalCostUsd)
                        : telemetry.estimatedReferenceCostUsd > 0
                          ? `~${formatUsd(telemetry.estimatedReferenceCostUsd)}`
                          : '$0.00'}
                    </div>
                    <div className="text-[11px] text-tertiary">
                      {telemetry.totalCostUsd > 0 && telemetry.estimatedReferenceCostUsd > 0
                        ? `另含未计费参考 ~${formatUsd(telemetry.estimatedReferenceCostUsd)}`
                        : telemetry.totalCostUsd === 0 && telemetry.estimatedReferenceCostUsd > 0
                          ? '中转未回传计费 · 按官方价折算参考'
                          : telemetry.hasUnbilledSessions
                            ? `免费额度/自定义中转 · ${telemetry.sessionCount} 会话`
                            : `共统计 ${telemetry.sessionCount} 个会话`}
                    </div>
                  </div>

                  <div className="rounded-lg border border-subtle bg-raised p-3 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-tertiary">
                      <span>总 Token 吞吐</span>
                      <Zap className="size-3.5 text-accent" />
                    </div>
                    <div className="text-xl font-semibold font-mono tabular-nums text-foreground">
                      {formatCompactNum(telemetry.totalTokens)}
                    </div>
                    <div className="text-[11px] text-tertiary font-mono">
                      入 {formatCompactNum(telemetry.totalInputTokens)} · 出 {formatCompactNum(telemetry.totalOutputTokens)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-subtle bg-raised p-3 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-tertiary">
                      <span>Prompt Cache 命中率</span>
                      <Sparkles className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    </div>
                    <div className="text-xl font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                      {telemetry.cacheHitPercent !== null ? `${telemetry.cacheHitPercent}%` : '—'}
                    </div>
                    <div className="text-[11px] text-tertiary font-mono">
                      命中 {formatCompactNum(telemetry.totalCacheReadTokens)} / {formatCompactNum(telemetry.totalInputTokens)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-subtle bg-raised p-3 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-tertiary">
                      <span>缓存复用量</span>
                      <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    </div>
                    <div className="text-xl font-semibold font-mono tabular-nums text-foreground">
                      {telemetry.estimatedCacheSavingsUsd > 0
                        ? `~${formatUsd(telemetry.estimatedCacheSavingsUsd)}`
                        : formatCompactNum(telemetry.totalCacheReadTokens)}
                    </div>
                    <div className="text-[11px] text-tertiary">
                      {telemetry.estimatedCacheSavingsUsd > 0
                        ? `按各模型缓存价差折算 (${formatCompactNum(telemetry.totalCacheReadTokens)} tok)`
                        : '免费/无官方定价模型 · 减少首字延迟'}
                    </div>
                  </div>
                </div>

                {telemetry.hasSnapshotOnlySessions && (
                  <div className="rounded-lg border border-subtle bg-sunken/50 px-3 py-2 text-[11px] text-tertiary">
                    统计口径说明：部分早期历史会话仅保留了末轮上下文输入快照；自本版本起的新对话轮次将按每步 API 调用精确累计全部输入与缓存，并按真实日期写入每日账本。
                  </div>
                )}

                {/* 14-Day Daily Bar Chart */}
                <div className="rounded-lg border border-subtle bg-raised p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">
                      近 14 天每日 Token 趋势{telemetry.usesDailyLedger ? '（按日精确账本）' : ''}
                    </span>
                    <span className="text-[11px] text-tertiary">悬停柱状条查看当日明细</span>
                  </div>
                  <div className="flex h-28 items-end gap-1.5 pt-2">
                    {telemetry.daily.map((d) => {
                      const pct = d.totalTokens > 0 ? Math.max(6, Math.round((d.totalTokens / maxDailyTokens) * 100)) : 2
                      const cachePct = d.totalTokens > 0 ? Math.min(100, Math.round((d.cacheReadTokens / d.totalTokens) * 100)) : 0
                      return (
                        <div
                          key={d.date}
                          title={`${d.date}\n会话: ${d.sessions}\nToken: ${formatCompactNum(d.totalTokens)} (缓存命中 ${cachePct}%)\n费用: ${formatUsd(d.costUsd)}`}
                          className="group flex-1 flex flex-col items-center gap-1 h-full justify-end"
                        >
                          <div className="relative w-full flex-1 flex items-end">
                            <div
                              style={{ height: `${pct}%` }}
                              className={cn(
                                'w-full rounded-t-[4px] transition-all',
                                d.totalTokens > 0
                                  ? 'bg-accent/75 group-hover:bg-accent'
                                  : 'bg-foreground/[0.06]',
                              )}
                            />
                          </div>
                          <span className="text-[9.5px] font-mono text-tertiary select-none">
                            {d.date.slice(5)}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>

                {/* Model Breakdown + Top Sessions */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="rounded-lg border border-subtle bg-raised p-3.5 space-y-2.5">
                    <div className="text-xs font-semibold text-foreground">按模型分布</div>
                    {telemetry.byModel.length === 0 ? (
                      <p className="text-xs text-tertiary py-4 text-center">暂无模型用量数据</p>
                    ) : (
                      <div className="space-y-2.5">
                        {telemetry.byModel.slice(0, 8).map((row) => (
                          <div key={row.model} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-[11.5px]">
                              <span className="truncate font-mono text-foreground" title={row.model}>
                                {row.model}
                              </span>
                              <span className="shrink-0 font-mono tabular-nums text-tertiary">
                                {formatCompactNum(row.totalTokens)}
                                {row.cacheHitPercent !== null ? ` · 缓存 ${row.cacheHitPercent}%` : ''}
                                {row.costUsd > 0
                                  ? ` · ${formatUsd(row.costUsd)}`
                                  : row.estimatedReferenceCostUsd > 0
                                    ? ` · ~${formatUsd(row.estimatedReferenceCostUsd)}`
                                    : ''}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.07]">
                              <div
                                className="h-full rounded-full bg-accent/80"
                                style={{ width: `${Math.max(3, (row.totalTokens / maxModelTokens) * 100)}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-lg border border-subtle bg-raised p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">Top 消耗会话排行</span>
                      <div className="inline-flex items-center rounded border border-subtle bg-paper p-0.5 text-[10.5px]">
                        <button
                          type="button"
                          onClick={() => setTopSortBy('tokens')}
                          className={cn(
                            'rounded px-1.5 py-0.5 cursor-pointer transition-colors',
                            topSortBy === 'tokens' ? 'bg-accent-tint text-accent font-medium' : 'text-tertiary hover:text-foreground',
                          )}
                        >
                          按 Token
                        </button>
                        <button
                          type="button"
                          onClick={() => setTopSortBy('cost')}
                          className={cn(
                            'rounded px-1.5 py-0.5 cursor-pointer transition-colors',
                            topSortBy === 'cost' ? 'bg-accent-tint text-accent font-medium' : 'text-tertiary hover:text-foreground',
                          )}
                        >
                          按费用
                        </button>
                      </div>
                    </div>
                    {telemetry.topSessions.length === 0 ? (
                      <p className="text-xs text-tertiary py-4 text-center">暂无会话消耗记录</p>
                    ) : (
                      <div className="divide-y divide-subtle/60 max-h-[210px] overflow-y-auto">
                        {[...telemetry.topSessions]
                          .sort((a, b) =>
                            topSortBy === 'cost'
                              ? (b.costUsd !== a.costUsd ? b.costUsd - a.costUsd : b.totalTokens - a.totalTokens)
                              : (b.totalTokens !== a.totalTokens ? b.totalTokens - a.totalTokens : b.costUsd - a.costUsd),
                          )
                          .map((s) => (
                          <div key={s.id} className="flex items-center justify-between gap-2 py-1.5 text-[11.5px]">
                            <div className="min-w-0">
                              <div className="truncate font-medium text-foreground">{s.name}</div>
                              <div className="truncate font-mono text-[10.5px] text-tertiary">
                                {s.model}
                                {s.cacheHitPercent !== null ? ` · 缓存 ${s.cacheHitPercent}%` : ''}
                                {s.isSnapshotOnly ? ' · 末轮快照' : ''}
                              </div>
                            </div>
                            <div className="shrink-0 text-right font-mono tabular-nums">
                              <div className="text-foreground">
                                {s.costUsd > 0 ? formatUsd(s.costUsd) : '—'}
                              </div>
                              <div className="text-[10.5px] text-tertiary">{formatCompactNum(s.totalTokens)}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        ) : (
          /* Visual Hooks Studio Tab */
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
            {/* Quick Templates */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-tertiary">
                一键填充常用 Hook 模板
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {HOOK_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.title}
                    type="button"
                    onClick={() => setForm({ ...tpl.preset })}
                    className="rounded-lg border border-subtle bg-raised p-2.5 text-left hover:border-accent/60 hover:bg-accent-tint/25 transition-colors cursor-pointer space-y-1"
                  >
                    <div className="text-xs font-semibold text-foreground">{tpl.title}</div>
                    <div className="text-[11px] text-tertiary leading-snug">{tpl.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Visual Hook Builder Form */}
            <form
              onSubmit={(e) => void handleCreateHook(e)}
              className="rounded-lg border border-subtle bg-raised p-3.5 space-y-3"
            >
              <div className="text-xs font-semibold text-foreground">新建自动化 Hook 规则</div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-tertiary">触发事件 (Event)</label>
                  <select
                    value={form.eventName}
                    onChange={(e) => setForm((prev) => ({ ...prev, eventName: e.target.value }))}
                    className="h-8 w-full rounded-md border border-subtle bg-paper px-2 text-xs text-foreground outline-none focus:border-accent/60 [color-scheme:inherit]"
                  >
                    {HOOK_EVENTS.map((ev) => (
                      <option key={ev.value} value={ev.value}>
                        {ev.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] text-tertiary">规则名称</label>
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="例如：保存后自动 Typecheck"
                    className="h-8 w-full rounded-md border border-subtle bg-paper px-2.5 text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                  />
                </div>

                {form.eventName === 'SchedulerTick' ? (
                  <div className="space-y-1">
                    <label className="text-[11px] text-tertiary">5 字段 Cron 表达式</label>
                    <input
                      type="text"
                      value={form.cron ?? ''}
                      onChange={(e) => setForm((prev) => ({ ...prev, cron: e.target.value }))}
                      placeholder="0 9 * * 1-5"
                      className="h-8 w-full rounded-md border border-subtle bg-paper px-2.5 font-mono text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                    />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label className="text-[11px] text-tertiary">匹配器正则 (Matcher，可选)</label>
                    <input
                      type="text"
                      value={form.matcher ?? ''}
                      onChange={(e) => setForm((prev) => ({ ...prev, matcher: e.target.value }))}
                      placeholder="例如：Edit|Write 或 Bash"
                      className="h-8 w-full rounded-md border border-subtle bg-paper px-2.5 font-mono text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 items-start">
                <div className="space-y-1">
                  <label className="text-[11px] text-tertiary">执行动作类型</label>
                  <select
                    value={form.actionType}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        actionType: e.target.value as CreateAutomationHookInput['actionType'],
                      }))
                    }
                    className="h-8 w-full rounded-md border border-subtle bg-paper px-2 text-xs text-foreground outline-none focus:border-accent/60 [color-scheme:inherit]"
                  >
                    <option value="prompt">触发 Agent Prompt</option>
                    <option value="webhook">发送 HTTP Webhook</option>
                    <option value="script">运行工作区脚本 (Bun)</option>
                  </select>
                </div>

                <div className="md:col-span-3 space-y-1">
                  <label className="text-[11px] text-tertiary">
                    {form.actionType === 'prompt'
                      ? 'Prompt 指令内容'
                      : form.actionType === 'webhook'
                        ? 'Webhook URL (POST JSON)'
                        : '工作区相对脚本路径 (如 scripts/check.ts)'}
                  </label>
                  {form.actionType === 'prompt' ? (
                    <input
                      type="text"
                      required
                      value={form.prompt ?? ''}
                      onChange={(e) => setForm((prev) => ({ ...prev, prompt: e.target.value }))}
                      placeholder="触发时发送给 Agent 的指令…"
                      className="h-8 w-full rounded-md border border-subtle bg-paper px-2.5 text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                    />
                  ) : form.actionType === 'webhook' ? (
                    <input
                      type="url"
                      required
                      value={form.webhookUrl ?? ''}
                      onChange={(e) => setForm((prev) => ({ ...prev, webhookUrl: e.target.value }))}
                      placeholder="https://hooks.example.com/notify"
                      className="h-8 w-full rounded-md border border-subtle bg-paper px-2.5 font-mono text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                    />
                  ) : (
                    <input
                      type="text"
                      required
                      value={form.scriptPath ?? ''}
                      onChange={(e) => setForm((prev) => ({ ...prev, scriptPath: e.target.value }))}
                      placeholder="scripts/post-edit-check.ts"
                      className="h-8 w-full rounded-md border border-subtle bg-paper px-2.5 font-mono text-xs text-foreground outline-none focus:border-accent/60 placeholder:text-tertiary"
                    />
                  )}
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={creatingHook}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent-solid px-3.5 text-xs font-semibold text-on-accent hover:opacity-90 disabled:opacity-45 cursor-pointer"
                >
                  {creatingHook ? <Spinner className="size-3" /> : <Plus className="size-3.5" />}
                  <span>添加并写入 automations.json</span>
                </button>
              </div>
            </form>

            {/* Existing Hooks List */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-tertiary">
                当前工作区已配置 Hooks ({hooks.length})
              </div>
              {hooks.length === 0 ? (
                <div className="rounded-lg border border-subtle bg-raised px-4 py-6 text-center text-xs text-tertiary">
                  当前工作区还没有配置 Hook，点击上方模板即可快速创建。
                </div>
              ) : (
                <div className="rounded-lg border border-subtle bg-raised divide-y divide-subtle/60">
                  {hooks.map((row) => (
                    <div key={row.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="rounded bg-accent-tint px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-accent">
                            {row.eventName}
                          </span>
                          <span className="text-xs font-medium text-foreground">{row.name}</span>
                          {row.matcher && (
                            <span className="rounded border border-subtle bg-sunken px-1.5 py-px font-mono text-[10px] text-tertiary">
                              /{row.matcher}/
                            </span>
                          )}
                          {row.cron && (
                            <span className="rounded border border-subtle bg-sunken px-1.5 py-px font-mono text-[10px] text-tertiary">
                              cron: {row.cron}
                            </span>
                          )}
                        </div>
                        <p className="text-[11.5px] text-tertiary truncate">{row.actionSummary}</p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleToggleHook(row)}
                          className={cn(
                            'h-6 rounded-full px-2.5 text-[11px] font-medium transition-colors cursor-pointer',
                            row.enabled
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-foreground/[0.08] text-tertiary',
                          )}
                        >
                          {row.enabled ? '已启用' : '已暂停'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteHook(row)}
                          aria-label="删除 Hook"
                          className="inline-grid size-6 place-items-center rounded text-tertiary hover:bg-fill-hover hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
