/**
 * Shiori Desktop Auto-Update Module (GitHub Releases)
 *
 * Checks `Edmine/Shiori` GitHub Releases (overrideable via `SHIORI_UPDATE_REPO`),
 * downloads the matching OS/arch asset with live progress + SHA-256 verification
 * against `SHA256SUMS.txt`, and hands off cleanly to the platform installer.
 *
 * Works seamlessly with unsigned open-source releases across Windows, macOS, and Linux.
 */

import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { arch, platform } from 'node:os'
import { app, BrowserWindow, net, shell } from 'electron'
import { mainLog, autoUpdateLog } from './logger'
import {
  getDismissedUpdateVersion,
  clearDismissedUpdateVersion,
} from '@craft-agent/shared/config'
import { RPC_CHANNELS, type UpdateInfo } from '../shared/types'
import type { EventSink } from '@craft-agent/server-core/transport'
import {
  compareSemver,
  downloadReleaseAsset,
  fetchLatestGithubRelease,
  normalizeVersion,
  verifyExistingDownload,
  type ResolvedReleaseUpdate,
  type UpdaterFetch,
} from './github-release-updater'

const PLATFORM = platform()
const ARCH = arch()
const IS_WINDOWS = PLATFORM === 'win32'
const IS_MAC = PLATFORM === 'darwin'
const IS_LINUX = PLATFORM === 'linux'

/** Use Electron's Chromium network stack so OS proxy and in-app Network Proxy settings apply. */
const updaterFetch: UpdaterFetch = (input, init) => net.fetch(String(input), init)

/**
 * Resolve the actual Shiori desktop app version (`apps/electron/package.json`),
 * NOT the upstream Craft Agents shared package version (`0.15.x`).
 */
function getShioriDesktopVersion(): string {
  try {
    const v = app.getVersion()
    if (v && /^\d+\.\d+\.\d+/.test(v)) return normalizeVersion(v)
  } catch { /* fallback below */ }
  return '0.2.2'
}

/**
 * Detect whether the Windows build is running as an unpacked portable ZIP
 * (next to `Shiori.exe` without an NSIS uninstaller) so we pick the matching asset.
 */
function isWindowsPortableBuild(): boolean {
  if (!IS_WINDOWS || !app.isPackaged) return false
  try {
    const exeDir = path.dirname(app.getPath('exe'))
    const hasUninstaller = fs.readdirSync(exeDir).some((f) => /^Uninstall.*\.exe$/i.test(f))
    return !hasUninstaller
  } catch {
    return false
  }
}

function getUpdateCacheDir(version: string): string {
  return path.join(app.getPath('userData'), 'updates', `v${normalizeVersion(version)}`)
}

function isAutoUpdateEnabled(): boolean {
  if (process.env.SHIORI_DISABLE_AUTO_UPDATE === '1') return false
  return true
}

// Module state — keeps track of update info for IPC queries
let updateInfo: UpdateInfo = {
  available: false,
  currentVersion: getShioriDesktopVersion(),
  latestVersion: null,
  downloadState: 'idle',
  downloadProgress: 0,
}

let eventSink: EventSink | null = null
let __isUpdating = false
let resolvedUpdate: ResolvedReleaseUpdate | null = null
let downloadedAssetPath: string | null = null
let checkInFlight: Promise<UpdateInfo> | null = null
let downloadInFlight: Promise<void> | null = null

let beforeUpdateQuitHook: (() => void) | null = null
let beforeUpdateInstallHook: (() => Promise<void>) | null = null
let installQuitFailedHook: (() => void) | null = null

export function setBeforeUpdateQuitHook(fn: () => void): void {
  beforeUpdateQuitHook = fn
}

export function setBeforeUpdateInstallHook(fn: () => Promise<void>): void {
  beforeUpdateInstallHook = fn
}

export function setInstallQuitFailedHook(fn: () => void): void {
  installQuitFailedHook = fn
}

export function isUpdating(): boolean {
  return __isUpdating
}

export function setAutoUpdateEventSink(sink: EventSink): void {
  eventSink = sink
}

export function getUpdateInfo(): UpdateInfo {
  return {
    ...updateInfo,
    currentVersion: getShioriDesktopVersion(),
  }
}

function broadcastUpdateInfo(): void {
  if (!eventSink) return
  eventSink(RPC_CHANNELS.update.AVAILABLE, { to: 'all' }, getUpdateInfo())
}

function broadcastDownloadProgress(progress: number): void {
  if (!eventSink) return
  eventSink(RPC_CHANNELS.update.DOWNLOAD_PROGRESS, { to: 'all' }, progress)
}

async function notifyMenuRebuild(): Promise<void> {
  try {
    const { rebuildMenu } = await import('./menu')
    rebuildMenu()
  } catch { /* ignore */ }
}

async function startBackgroundDownload(update: ResolvedReleaseUpdate): Promise<void> {
  if (downloadInFlight) return downloadInFlight

  const destPath = path.join(getUpdateCacheDir(update.version), update.asset.name)

  downloadInFlight = (async () => {
    try {
      // Reuse already-downloaded, SHA-verified file if present
      if (await verifyExistingDownload(destPath, update.expectedSha256)) {
        mainLog.info(`[auto-update] Verified cached update ready: ${destPath}`)
        downloadedAssetPath = destPath
        updateInfo = {
          ...updateInfo,
          available: true,
          latestVersion: update.version,
          downloadState: 'ready',
          downloadProgress: 100,
          error: undefined,
        }
        broadcastUpdateInfo()
        await notifyMenuRebuild()
        return
      }

      updateInfo = {
        ...updateInfo,
        available: true,
        latestVersion: update.version,
        downloadState: 'downloading',
        downloadProgress: 0,
        error: undefined,
      }
      broadcastUpdateInfo()

      autoUpdateLog.info(`Downloading Shiori v${update.version} (${update.asset.name})...`)
      const verifiedPath = await downloadReleaseAsset({
        url: update.asset.browser_download_url,
        destPath,
        expectedSize: update.asset.size,
        expectedSha256: update.expectedSha256,
        fetchImpl: updaterFetch,
        onProgress: (percent) => {
          updateInfo = { ...updateInfo, downloadProgress: percent }
          broadcastDownloadProgress(percent)
        },
      })

      downloadedAssetPath = verifiedPath
      autoUpdateLog.info(`Update downloaded and verified: v${update.version} -> ${verifiedPath}`)
      updateInfo = {
        ...updateInfo,
        available: true,
        latestVersion: update.version,
        downloadState: 'ready',
        downloadProgress: 100,
        error: undefined,
      }
      broadcastUpdateInfo()
      await notifyMenuRebuild()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Download failed'
      autoUpdateLog.error('Update download failed', error)
      updateInfo = {
        ...updateInfo,
        downloadState: 'error',
        error: message,
      }
      broadcastUpdateInfo()
    } finally {
      downloadInFlight = null
    }
  })()

  return downloadInFlight
}

interface CheckOptions {
  /** If true, automatically start download when update is found (default: true) */
  autoDownload?: boolean
}

/**
 * Check GitHub Releases for a newer version of Shiori Desktop.
 */
export async function checkForUpdates(options: CheckOptions = {}): Promise<UpdateInfo> {
  const currentVersion = getShioriDesktopVersion()
  updateInfo = { ...updateInfo, currentVersion }

  if (!isAutoUpdateEnabled()) {
    updateInfo = {
      available: false,
      currentVersion,
      latestVersion: null,
      downloadState: 'idle',
      downloadProgress: 0,
    }
    return getUpdateInfo()
  }

  if (checkInFlight) return checkInFlight

  const { autoDownload = true } = options

  checkInFlight = (async () => {
    try {
      mainLog.info(`[auto-update] Checking GitHub Releases (current v${currentVersion})...`)
      const latest = await fetchLatestGithubRelease({
        target: {
          platform: PLATFORM,
          arch: ARCH,
          isPortable: isWindowsPortableBuild(),
        },
        fetchImpl: updaterFetch,
      })

      if (!latest) {
        updateInfo = {
          available: false,
          currentVersion,
          latestVersion: currentVersion,
          downloadState: 'idle',
          downloadProgress: 0,
          error: undefined,
        }
        broadcastUpdateInfo()
        return getUpdateInfo()
      }

      if (compareSemver(latest.version, currentVersion) <= 0) {
        mainLog.info(`[auto-update] Already up to date (current v${currentVersion}, latest v${latest.version})`)
        resolvedUpdate = null
        updateInfo = {
          available: false,
          currentVersion,
          latestVersion: latest.version,
          downloadState: 'idle',
          downloadProgress: 0,
          error: undefined,
        }
        broadcastUpdateInfo()
        return getUpdateInfo()
      }

      resolvedUpdate = latest
      autoUpdateLog.info(`Update available: v${currentVersion} -> v${latest.version} (${latest.asset.name})`)

      const cachedPath = path.join(getUpdateCacheDir(latest.version), latest.asset.name)
      if (await verifyExistingDownload(cachedPath, latest.expectedSha256)) {
        downloadedAssetPath = cachedPath
        updateInfo = {
          available: true,
          currentVersion,
          latestVersion: latest.version,
          downloadState: 'ready',
          downloadProgress: 100,
          error: undefined,
        }
        broadcastUpdateInfo()
        await notifyMenuRebuild()
        return getUpdateInfo()
      }

      if (autoDownload) {
        updateInfo = {
          available: true,
          currentVersion,
          latestVersion: latest.version,
          downloadState: 'downloading',
          downloadProgress: 0,
          error: undefined,
        }
        broadcastUpdateInfo()
        // Kick off download without blocking the IPC check response indefinitely
        void startBackgroundDownload(latest)
      } else {
        updateInfo = {
          available: true,
          currentVersion,
          latestVersion: latest.version,
          downloadState: 'idle',
          downloadProgress: 0,
          error: undefined,
        }
        broadcastUpdateInfo()
      }

      return getUpdateInfo()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Check failed'
      autoUpdateLog.error('Update check failed', error)
      updateInfo = {
        ...updateInfo,
        currentVersion,
        downloadState: 'error',
        error: message,
      }
      broadcastUpdateInfo()
      return getUpdateInfo()
    } finally {
      checkInFlight = null
    }
  })()

  return checkInFlight
}

/**
 * Launch the downloaded installer/package and gracefully shut down Shiori when needed.
 */
export async function installUpdate(): Promise<void> {
  // If user clicked install while available-but-not-downloaded, download first
  if (updateInfo.downloadState !== 'ready' && resolvedUpdate) {
    await startBackgroundDownload(resolvedUpdate)
  }

  if (updateInfo.downloadState !== 'ready' || !downloadedAssetPath || !fs.existsSync(downloadedAssetPath)) {
    throw new Error('No update ready to install')
  }

  const assetPath = downloadedAssetPath
  const lower = assetPath.toLowerCase()
  autoUpdateLog.info(`Installing update from ${assetPath}...`)

  updateInfo = { ...updateInfo, downloadState: 'installing' }
  broadcastUpdateInfo()
  clearDismissedUpdateVersion()

  // For archive/image formats (Windows portable ZIP, macOS DMG/ZIP, Linux AppImage):
  // open the package directly or reveal it so the user can swap cleanly without losing running state.
  if ((IS_WINDOWS && lower.endsWith('.zip')) || IS_MAC || IS_LINUX) {
    if (IS_LINUX && lower.endsWith('.appimage')) {
      try {
        fs.chmodSync(assetPath, 0o755)
      } catch { /* ignore */ }
      shell.showItemInFolder(assetPath)
    } else {
      const openErr = await shell.openPath(assetPath)
      if (openErr) {
        shell.showItemInFolder(assetPath)
      }
    }
    updateInfo = { ...updateInfo, downloadState: 'ready' }
    broadcastUpdateInfo()
    return
  }

  // Windows NSIS Setup .exe: flush app state cleanly, launch installer detached, then exit.
  __isUpdating = true
  autoUpdateLog.info('installUpdate pre-quit', {
    electronWindowCount: BrowserWindow.getAllWindows().length,
    downloadState: updateInfo.downloadState,
    latestVersion: updateInfo.latestVersion,
  })

  try {
    beforeUpdateQuitHook?.()
  } catch (err) {
    autoUpdateLog.error('beforeUpdateQuit hook failed', err)
  }

  try {
    await beforeUpdateInstallHook?.()
  } catch (err) {
    autoUpdateLog.error('beforeUpdateInstall cleanup hook failed', err)
  }

  try {
    const child = spawn(assetPath, [], {
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
    app.exit(0)
  } catch (error) {
    __isUpdating = false
    autoUpdateLog.error('Failed to launch update installer', error)
    updateInfo = {
      ...updateInfo,
      downloadState: 'error',
      error: error instanceof Error ? error.message : 'Failed to launch installer',
    }
    broadcastUpdateInfo()
    try {
      installQuitFailedHook?.()
    } catch (hookErr) {
      autoUpdateLog.error('installQuitFailed hook failed', hookErr)
    }
    throw error
  }
}

export interface UpdateOnLaunchResult {
  action: 'none' | 'skipped' | 'ready' | 'downloading'
  reason?: string
  version?: string | null
}

/**
 * Check for updates silently on app launch (packaged builds only so dev sessions stay quiet).
 */
export async function checkForUpdatesOnLaunch(): Promise<UpdateOnLaunchResult> {
  if (!isAutoUpdateEnabled()) {
    return { action: 'none', reason: 'disabled' }
  }
  if (!app.isPackaged) {
    return { action: 'none', reason: 'development' }
  }

  autoUpdateLog.info('Checking for updates on launch...')
  const info = await checkForUpdates({ autoDownload: true })

  if (!info.available) {
    return { action: 'none' }
  }

  const dismissedVersion = getDismissedUpdateVersion()
  if (dismissedVersion === info.latestVersion) {
    mainLog.info(`[auto-update] Update ${info.latestVersion} was dismissed, skipping notification`)
    return { action: 'skipped', reason: 'dismissed', version: info.latestVersion }
  }

  if (info.downloadState === 'ready') {
    return { action: 'ready', version: info.latestVersion }
  }

  return { action: 'downloading', version: info.latestVersion }
}
