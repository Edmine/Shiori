/**
 * AppSettingsPage
 *
 * Global app-level settings that apply across all workspaces.
 *
 * Settings:
 * - Notifications
 * - Network (proxy)
 * - About (version, updates)
 *
 * Note: AI settings (connections, model, thinking) have been moved to AiSettingsPage.
 * Note: Appearance settings (theme, font) have been moved to AppearanceSettingsPage.
 */

import { useState, useEffect, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, FolderOpen, Puzzle, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import type { UserExtensionsStatus } from '@craft-agent/shared/protocol'
import { Button } from '@/components/ui/button'
import { HeaderMenu } from '@/components/ui/HeaderMenu'
import { routes } from '@/lib/navigate'
import { Spinner } from '@craft-agent/ui'
import type { DetailsPageMeta } from '@/lib/navigation-registry'
import type { NetworkProxySettings } from '../../../shared/types'

import {
  SettingsPage,
  SettingsSection,
  SettingsCard,
  SettingsCardFooter,
  SettingsRow,
  SettingsToggle,
  SettingsInput,
} from '@/components/settings'
import { useUpdateChecker } from '@/hooks/useUpdateChecker'

export const meta: DetailsPageMeta = {
  navigator: 'settings',
  slug: 'app',
}

// ============================================
// Proxy form helpers
// ============================================

interface ProxyFormState {
  enabled: boolean
  httpProxy: string
  httpsProxy: string
  noProxy: string
}

const EMPTY_PROXY_FORM: ProxyFormState = {
  enabled: false,
  httpProxy: '',
  httpsProxy: '',
  noProxy: '',
}

function toProxyFormState(settings?: NetworkProxySettings): ProxyFormState {
  if (!settings) return EMPTY_PROXY_FORM
  return {
    enabled: settings.enabled,
    httpProxy: settings.httpProxy ?? '',
    httpsProxy: settings.httpsProxy ?? '',
    noProxy: settings.noProxy ?? '',
  }
}

function toNetworkProxySettings(form: ProxyFormState): NetworkProxySettings {
  return {
    enabled: form.enabled,
    httpProxy: form.httpProxy.trim() || undefined,
    httpsProxy: form.httpsProxy.trim() || undefined,
    noProxy: form.noProxy.trim() || undefined,
  }
}

function validateProxyUrl(url: string): string | undefined {
  if (!url.trim()) return undefined
  try {
    const parsed = new URL(url.trim())
    if (!['http:', 'https:', 'socks4:', 'socks5:'].includes(parsed.protocol)) {
      return 'proxyErrorProtocol'
    }
    return undefined
  } catch {
    return 'proxyErrorFormat'
  }
}

// ============================================
// Main Component
// ============================================

export default function AppSettingsPage() {
  const { t } = useTranslation()

  // Notifications state
  const [notificationsEnabled, setNotificationsEnabled] = useState(true)

  // Power state
  const [keepAwakeEnabled, setKeepAwakeEnabled] = useState(false)

  // Tools state
  const [browserToolEnabled, setBrowserToolEnabled] = useState(true)

  // Proxy state
  const [proxyForm, setProxyForm] = useState<ProxyFormState>(EMPTY_PROXY_FORM)
  const [savedProxyForm, setSavedProxyForm] = useState<ProxyFormState>(EMPTY_PROXY_FORM)
  const [proxyError, setProxyError] = useState<string | undefined>()
  const [isSavingProxy, setIsSavingProxy] = useState(false)

  const [extStatus, setExtStatus] = useState<UserExtensionsStatus | null>(null)
  const [extLoading, setExtLoading] = useState(false)
  const [extReloading, setExtReloading] = useState(false)

  const loadExtensionsStatus = useCallback(async () => {
    if (!window.electronAPI?.getUserExtensionsStatus) return
    setExtLoading(true)
    try {
      const status = await window.electronAPI.getUserExtensionsStatus()
      setExtStatus(status)
    } catch {
      // ignore
    } finally {
      setExtLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadExtensionsStatus()
  }, [loadExtensionsStatus])

  const handleReloadExtensions = useCallback(async () => {
    if (!window.electronAPI?.reloadUserExtensions || extReloading) return
    setExtReloading(true)
    try {
      const res = await window.electronAPI.reloadUserExtensions()
      setExtStatus(res.status)
      if (res.ok) {
        toast.success('已热重载用户扩展', {
          description:
            res.reloadedSessions > 0
              ? `已重载 ${res.reloadedSessions} 个活跃 Pi 会话`
              : '已刷新磁盘扩展列表（新建 Pi 会话时自动加载）',
        })
      } else {
        toast.error('热重载扩展失败', { description: res.error })
      }
    } catch (err) {
      toast.error('热重载扩展失败', { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setExtReloading(false)
    }
  }, [extReloading])

  // Auto-update state (Check Now / Update Ready only shown in Electron, not WebUI)
  const isElectron = window.electronAPI.getRuntimeEnvironment() === 'electron'
  const updateChecker = useUpdateChecker()
  const [isCheckingForUpdates, setIsCheckingForUpdates] = useState(false)

  const handleCheckForUpdates = useCallback(async () => {
    setIsCheckingForUpdates(true)
    try {
      await updateChecker.checkForUpdates()
    } finally {
      setIsCheckingForUpdates(false)
    }
  }, [updateChecker])

  // Load settings on mount
  const loadSettings = useCallback(async () => {
    if (!window.electronAPI) return
    try {
      const [notificationsOn, keepAwakeOn, browserToolOn, proxySettings] = await Promise.all([
        window.electronAPI.getNotificationsEnabled(),
        window.electronAPI.getKeepAwakeWhileRunning(),
        window.electronAPI.getBrowserToolEnabled(),
        window.electronAPI.getNetworkProxySettings(),
      ])
      setNotificationsEnabled(notificationsOn)
      setKeepAwakeEnabled(keepAwakeOn)
      setBrowserToolEnabled(browserToolOn)
      const form = toProxyFormState(proxySettings)
      setProxyForm(form)
      setSavedProxyForm(form)
    } catch (error) {
      console.error('Failed to load settings:', error)
    }
  }, [])

  useEffect(() => {
    loadSettings()
  }, [])

  const handleNotificationsEnabledChange = useCallback(async (enabled: boolean) => {
    setNotificationsEnabled(enabled)
    await window.electronAPI.setNotificationsEnabled(enabled)
  }, [])

  const handleKeepAwakeEnabledChange = useCallback(async (enabled: boolean) => {
    setKeepAwakeEnabled(enabled)
    await window.electronAPI.setKeepAwakeWhileRunning(enabled)
  }, [])

  const handleBrowserToolEnabledChange = useCallback(async (enabled: boolean) => {
    setBrowserToolEnabled(enabled)
    await window.electronAPI.setBrowserToolEnabled(enabled)
  }, [])

  // Proxy handlers
  const isProxyDirty = useMemo(() => {
    return JSON.stringify(proxyForm) !== JSON.stringify(savedProxyForm)
  }, [proxyForm, savedProxyForm])

  const handleSaveProxy = useCallback(async () => {
    // Validate URLs
    const httpErr = validateProxyUrl(proxyForm.httpProxy)
    const httpsErr = validateProxyUrl(proxyForm.httpsProxy)
    if (httpErr || httpsErr) {
      setProxyError(httpErr || httpsErr)
      return
    }
    setProxyError(undefined)
    setIsSavingProxy(true)
    try {
      const settings = toNetworkProxySettings(proxyForm)
      await window.electronAPI.setNetworkProxySettings(settings)
      // Re-read persisted state to confirm
      const persisted = await window.electronAPI.getNetworkProxySettings()
      const form = toProxyFormState(persisted)
      setProxyForm(form)
      setSavedProxyForm(form)
    } catch (error) {
      setProxyError(error instanceof Error ? error.message : 'Failed to save')
    } finally {
      setIsSavingProxy(false)
    }
  }, [proxyForm])

  const handleResetProxy = useCallback(() => {
    setProxyForm(savedProxyForm)
    setProxyError(undefined)
  }, [savedProxyForm])

  return (
    <SettingsPage
      title={t("settings.app.title")}
      description={t("settings.app.description")}
      actions={<HeaderMenu route={routes.view.settings('app')} helpFeature="app-settings" />}
    >
      {/* Notifications · Power · Tools: one card. Each toggle names itself, so three one-row cards
          under three headings only added boxes (HIG Simplicity: group by layout, not containers). */}
      <SettingsCard>
        <SettingsToggle
          label={t("settings.notifications.desktopNotifications")}
          description={t("settings.notifications.desktopNotificationsDesc")}
          checked={notificationsEnabled}
          onCheckedChange={handleNotificationsEnabledChange}
        />
        <SettingsToggle
          label={t("settings.power.keepScreenAwake")}
          description={t("settings.power.keepScreenAwakeDesc")}
          checked={keepAwakeEnabled}
          onCheckedChange={handleKeepAwakeEnabledChange}
        />
        <SettingsToggle
          label={t("settings.tools.builtInBrowser")}
          description={t("settings.tools.builtInBrowserDesc")}
          checked={browserToolEnabled}
          onCheckedChange={handleBrowserToolEnabledChange}
        />
      </SettingsCard>

      {/* Network */}
      <SettingsSection title={t("settings.network.title")}>
        <SettingsCard>
          <SettingsToggle
            label={t("settings.network.httpProxy")}
            description={t("settings.network.httpProxyDesc")}
            checked={proxyForm.enabled}
            onCheckedChange={(enabled) => setProxyForm(prev => ({ ...prev, enabled }))}
          />
          {proxyForm.enabled && (
            <>
              <SettingsInput
                label={t("settings.network.httpProxyLabel")}
                value={proxyForm.httpProxy}
                onChange={(value) => setProxyForm(prev => ({ ...prev, httpProxy: value }))}
                placeholder={t("settings.network.proxyPlaceholder")}
                inCard
              />
              <SettingsInput
                label={t("settings.network.httpsProxyLabel")}
                value={proxyForm.httpsProxy}
                onChange={(value) => setProxyForm(prev => ({ ...prev, httpsProxy: value }))}
                placeholder={t("settings.network.proxyPlaceholder")}
                inCard
              />
              <SettingsInput
                label={t("settings.network.bypassRules")}
                value={proxyForm.noProxy}
                onChange={(value) => setProxyForm(prev => ({ ...prev, noProxy: value }))}
                placeholder={t("settings.network.bypassPlaceholder")}
                inCard
              />
            </>
          )}
          {(isProxyDirty || proxyError) && (
            <SettingsCardFooter>
              {proxyError && (
                <span className="mr-auto text-label-sm text-destructive">{proxyError === 'proxyErrorProtocol' ? t("settings.network.proxyErrorProtocol") : proxyError === 'proxyErrorFormat' ? t("settings.network.proxyErrorFormat") : proxyError}</span>
              )}
              <Button
                variant="ghost"
                size="md"
                onClick={handleResetProxy}
                disabled={!isProxyDirty || isSavingProxy}
              >
                {t("common.reset")}
              </Button>
              <Button
                variant="primary"
                size="md"
                onClick={handleSaveProxy}
                disabled={!isProxyDirty || isSavingProxy}
              >
                {isSavingProxy ? (
                  <>
                    <Spinner />
                    {t("common.saving")}
                  </>
                ) : (
                  t("common.save")
                )}
              </Button>
            </SettingsCardFooter>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* About */}
      <SettingsSection title={t("settings.about.title")}>
        <SettingsCard>
          <SettingsRow label={t("settings.about.version")}>
            <div className="flex items-center gap-2">
              <span className="text-label text-secondary tabular-nums">
                {updateChecker.updateInfo?.currentVersion
                  ? `Shiori v${updateChecker.updateInfo.currentVersion}`
                  : t("common.loading")}
              </span>
              {isElectron && updateChecker.isDownloading && updateChecker.updateInfo?.latestVersion && (
                <div className="flex items-center gap-2 text-label-sm text-tertiary">
                  <Spinner />
                  <span>{t("settings.about.downloading", { version: updateChecker.updateInfo.latestVersion, percent: updateChecker.downloadProgress })}</span>
                </div>
              )}
            </div>
          </SettingsRow>
          <SettingsRow
            label={t("settings.about.upstreamBaseline", "核心引擎基线")}
            description={t("settings.about.upstreamBaselineDesc", "基于 Craft Agents 开源架构深度定制，本地数据独立存储于 ~/.shiori/。")}
          >
            <span className="text-label-sm text-tertiary tabular-nums">Craft Agents 0.15.11</span>
          </SettingsRow>
          {isElectron && (
            <SettingsRow
              label={t("settings.about.updates", "软件更新")}
              description={
                updateChecker.updateInfo?.downloadState === 'error' && updateChecker.updateInfo.error
                  ? updateChecker.updateInfo.error
                  : t("settings.about.updatesDesc", "自动检测 Edmine/Shiori GitHub Releases 并通过 SHA-256 校验安装包。")
              }
            >
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="md"
                  onClick={() => window.electronAPI.openUrl('https://github.com/Edmine/Shiori/releases')}
                >
                  {t("settings.about.openReleases", "Releases")}
                </Button>
                {updateChecker.isReadyToInstall && updateChecker.updateInfo?.latestVersion ? (
                  <Button
                    variant="primary"
                    size="md"
                    onClick={updateChecker.installUpdate}
                  >
                    {t("settings.about.restartToUpdate", { version: updateChecker.updateInfo.latestVersion })}
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="md"
                    disabled={updateChecker.isChecking || updateChecker.isDownloading}
                    onClick={() => void updateChecker.checkForUpdates()}
                  >
                    {(updateChecker.isChecking || updateChecker.isDownloading) && <Spinner />}
                    {updateChecker.isChecking
                      ? t("settings.about.checkingForUpdates", "正在检查…")
                      : updateChecker.isDownloading && updateChecker.updateInfo?.latestVersion
                        ? t("settings.about.downloading", { version: updateChecker.updateInfo.latestVersion, percent: updateChecker.downloadProgress })
                        : t("settings.about.checkForUpdates", "检查更新")}
                  </Button>
                )}
              </div>
            </SettingsRow>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* User-Level Pi Extensions */}
      <SettingsSection
        title="用户扩展 (Pi Extensions)"
        description="在配置目录手动创建 agent/extensions 文件夹后自动启用；默认不创建目录、不加载任何外部脚本。"
      >
        <SettingsCard>
          <SettingsRow
            label="扩展目录路径"
            description={
              extStatus
                ? extStatus.disabledByEnv
                  ? '已通过环境变量 SHIORI_DISABLE_EXTENSIONS=1 暂停加载'
                  : extStatus.exists
                    ? `已启用 · 发现 ${extStatus.extensions.length} 个扩展${extStatus.activePiSessions > 0 ? `（${extStatus.activePiSessions} 个活跃 Pi 会话）` : ''}`
                    : '目录尚未创建（未启用）。手动新建该目录并在其下放入 extensions/*.ts 即可生效。'
                : '正在检测…'
            }
          >
            <div className="flex items-center gap-2">
              {extStatus && (
                <Button
                  variant="ghost"
                  size="md"
                  onClick={() => {
                    const target = extStatus.exists ? extStatus.agentDir : extStatus.configDir
                    if (window.electronAPI?.showInFolder) {
                      void window.electronAPI.showInFolder(target)
                    }
                  }}
                >
                  <FolderOpen className="size-3.5 mr-1.5" />
                  {extStatus.exists ? '打开目录' : '打开配置目录'}
                </Button>
              )}
              <Button
                variant="secondary"
                size="md"
                disabled={extReloading || extLoading}
                onClick={() => void handleReloadExtensions()}
              >
                <RefreshCw className={`size-3.5 mr-1.5 ${extReloading || extLoading ? 'animate-spin' : ''}`} />
                热重载
              </Button>
            </div>
          </SettingsRow>

          {extStatus && (
            <div className="border-t border-subtle px-4 py-2.5 text-[11.5px] font-mono text-tertiary break-all bg-sunken/40">
              {extStatus.agentDir}
            </div>
          )}

          {extStatus && extStatus.extensions.length > 0 && (
            <div className="border-t border-subtle divide-y divide-subtle/60">
              {extStatus.extensions.map((ext) => (
                <div key={ext.path} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Puzzle className="size-3.5 shrink-0 text-accent" />
                      <span className="text-xs font-medium text-foreground truncate">{ext.name}</span>
                      <span
                        className={`rounded-full px-1.5 py-px text-[10px] font-medium ${
                          ext.loaded
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-foreground/[0.07] text-tertiary'
                        }`}
                      >
                        {ext.loaded ? '已加载' : '待会话加载'}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10.5px] text-tertiary truncate" title={ext.path}>
                      {ext.path}
                    </div>
                  </div>
                  {ext.commands.length > 0 && (
                    <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                      {ext.commands.map((cmd) => (
                        <span
                          key={cmd}
                          className="rounded border border-subtle bg-paper px-1.5 py-0.5 font-mono text-[10px] text-accent"
                        >
                          /{cmd}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {extStatus && (extStatus.errors.length > 0 || extStatus.warnings.length > 0) && (
            <div className="border-t border-subtle p-3.5 space-y-2 bg-sunken/30">
              {extStatus.errors.map((err, idx) => (
                <div
                  key={`err-${idx}`}
                  className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-700 dark:text-rose-300 space-y-0.5"
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="size-3.5 shrink-0" />
                    <span className="font-mono truncate">{err.path}</span>
                  </div>
                  <p className="break-words">{err.message}</p>
                </div>
              ))}
              {extStatus.warnings.map((warn, idx) => (
                <div
                  key={`warn-${idx}`}
                  className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-800 dark:text-amber-200 space-y-0.5"
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="size-3.5 shrink-0" />
                    <span className="font-mono truncate">{warn.path}</span>
                  </div>
                  <p className="break-words">{warn.message}</p>
                </div>
              ))}
            </div>
          )}
        </SettingsCard>
      </SettingsSection>
    </SettingsPage>
  )
}
