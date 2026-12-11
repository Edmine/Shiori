/**
 * GitHub Releases updater engine for Shiori Desktop.
 *
 * Designed specifically for open-source unsigned desktop releases hosted on
 * GitHub Releases (`Edmine/Shiori` by default):
 * - Queries GitHub Releases API (`/releases/latest`)
 * - Matches the right installer/package asset for current OS + architecture
 * - Fetches & verifies against `SHA256SUMS.txt` published by release.yml
 * - Streams download to a `.part` file with real-time progress reporting
 * - Atomically promotes verified downloads and reuses intact cached files
 */

import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'

export const DEFAULT_GITHUB_RELEASE_REPO = 'Edmine/Shiori'

export type UpdaterFetch = (input: string | URL, init?: RequestInit) => Promise<Response>

export interface GithubReleaseAsset {
  name: string
  browser_download_url: string
  size?: number
}

export interface GithubReleasePayload {
  tag_name: string
  name?: string
  html_url?: string
  draft?: boolean
  prerelease?: boolean
  assets?: GithubReleaseAsset[]
}

export interface ResolvedReleaseUpdate {
  version: string
  tagName: string
  releaseUrl: string
  asset: GithubReleaseAsset
  expectedSha256?: string
}

export interface AssetSelectionTarget {
  platform: NodeJS.Platform
  arch: string
  /** True when running from an unpacked portable ZIP on Windows. */
  isPortable?: boolean
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '')
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string | null
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersion(raw)
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  }
}

/**
 * Compare two SemVer strings (`v0.2.3` vs `0.2.2`).
 * Returns `1` if `a > b`, `-1` if `a < b`, `0` if equal or unparseable.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1

  // Stable release > prerelease of same core version
  if (pa.prerelease === null && pb.prerelease !== null) return 1
  if (pa.prerelease !== null && pb.prerelease === null) return -1
  if (pa.prerelease !== null && pb.prerelease !== null && pa.prerelease !== pb.prerelease) {
    return pa.prerelease > pb.prerelease ? 1 : -1
  }
  return 0
}

/**
 * Parse GNU `sha256sum` output (`SHA256SUMS.txt`) into a filename → lowercase hex map.
 */
export function parseSha256Sums(text: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^([a-fA-F0-9]{64})\s+[*]?(.+)$/)
    if (!match) continue
    const hash = match[1]!.toLowerCase()
    const fileName = path.basename(match[2]!.trim())
    if (fileName) map.set(fileName, hash)
  }
  return map
}

/**
 * Pick the best downloadable asset for the current OS / CPU architecture.
 */
export function selectReleaseAsset(
  assets: readonly GithubReleaseAsset[],
  target: AssetSelectionTarget,
): GithubReleaseAsset | null {
  const list = assets.filter((a) => a && typeof a.name === 'string' && typeof a.browser_download_url === 'string')
  if (list.length === 0) return null

  const lower = (a: GithubReleaseAsset) => a.name.toLowerCase()

  if (target.platform === 'win32') {
    const archHint = target.arch === 'arm64' ? 'arm64' : 'x64'
    const installer =
      list.find((a) => lower(a).endsWith('.exe') && lower(a).includes('setup') && lower(a).includes(archHint)) ??
      list.find((a) => lower(a).endsWith('.exe') && lower(a).includes('setup')) ??
      list.find((a) => lower(a).endsWith('.exe'))
    const portable =
      list.find((a) => lower(a).endsWith('.zip') && lower(a).includes('win') && lower(a).includes(archHint)) ??
      list.find((a) => lower(a).endsWith('.zip') && lower(a).includes('win'))

    return target.isPortable ? (portable ?? installer ?? null) : (installer ?? portable ?? null)
  }

  if (target.platform === 'darwin') {
    const archHint = target.arch === 'arm64' ? 'arm64' : 'x64'
    const otherArch = archHint === 'arm64' ? 'x64' : 'arm64'
    const matchesArch = (a: GithubReleaseAsset) =>
      lower(a).includes(archHint) || !lower(a).includes(otherArch)

    return (
      list.find((a) => lower(a).endsWith('.dmg') && matchesArch(a)) ??
      list.find((a) => lower(a).endsWith('.zip') && !lower(a).includes('win') && matchesArch(a)) ??
      list.find((a) => lower(a).endsWith('.dmg')) ??
      null
    )
  }

  if (target.platform === 'linux') {
    const archHint = target.arch === 'arm64' ? 'arm64' : 'x64'
    return (
      list.find((a) => lower(a).endsWith('.appimage') && lower(a).includes(archHint)) ??
      list.find((a) => lower(a).endsWith('.appimage')) ??
      null
    )
  }

  return null
}

/**
 * Compute lowercase hex SHA-256 of an on-disk file.
 */
export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()))
  })
}

export async function verifyExistingDownload(
  filePath: string,
  expectedSha256?: string,
): Promise<boolean> {
  try {
    if (!fs.existsSync(filePath)) return false
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size <= 0) return false
    if (!expectedSha256) return true
    const actual = await computeFileSha256(filePath)
    return actual === expectedSha256.toLowerCase()
  } catch {
    return false
  }
}

export function resolveGithubReleaseRepo(): string {
  const custom = process.env.SHIORI_UPDATE_REPO?.trim()
  if (custom && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(custom)) {
    return custom
  }
  return DEFAULT_GITHUB_RELEASE_REPO
}

/**
 * Query GitHub Releases API for the latest stable release and resolve the
 * matching platform asset + optional SHA-256 digest from `SHA256SUMS.txt`.
 */
export async function fetchLatestGithubRelease(
  options: {
    repo?: string
    target: AssetSelectionTarget
    fetchImpl?: UpdaterFetch
    signal?: AbortSignal
  },
): Promise<ResolvedReleaseUpdate | null> {
  const repo = options.repo ?? resolveGithubReleaseRepo()
  const fetchFn = options.fetchImpl ?? fetch
  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`

  const res = await fetchFn(apiUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Shiori-Desktop-Updater',
    },
    signal: options.signal,
  })

  if (!res.ok) {
    throw new Error(`GitHub release check failed (HTTP ${res.status})`)
  }

  const payload = (await res.json()) as GithubReleasePayload
  if (!payload?.tag_name || payload.draft || payload.prerelease) {
    return null
  }

  const assets = Array.isArray(payload.assets) ? payload.assets : []
  const asset = selectReleaseAsset(assets, options.target)
  if (!asset) return null

  let expectedSha256: string | undefined
  const checksumAsset = assets.find((a) => a.name.toUpperCase() === 'SHA256SUMS.TXT')
  if (checksumAsset?.browser_download_url) {
    try {
      const sumRes = await fetchFn(checksumAsset.browser_download_url, {
        headers: { 'User-Agent': 'Shiori-Desktop-Updater' },
        signal: options.signal,
      })
      if (sumRes.ok) {
        const sums = parseSha256Sums(await sumRes.text())
        expectedSha256 = sums.get(asset.name)
      }
    } catch {
      // Non-fatal: proceed if checksum file temporarily unreachable
    }
  }

  return {
    version: normalizeVersion(payload.tag_name),
    tagName: payload.tag_name,
    releaseUrl: payload.html_url || `https://github.com/${repo}/releases/tag/${payload.tag_name}`,
    asset,
    expectedSha256,
  }
}

/**
 * Stream-download a release asset to `destPath` via a `.part` temp file,
 * reporting throttled percentage progress and verifying SHA-256 before rename.
 */
export async function downloadReleaseAsset(options: {
  url: string
  destPath: string
  expectedSize?: number
  expectedSha256?: string
  onProgress?: (percent: number) => void
  fetchImpl?: UpdaterFetch
  signal?: AbortSignal
}): Promise<string> {
  const fetchFn = options.fetchImpl ?? fetch
  const dir = path.dirname(options.destPath)
  fs.mkdirSync(dir, { recursive: true })

  const partPath = `${options.destPath}.part`
  const res = await fetchFn(options.url, {
    headers: { 'User-Agent': 'Shiori-Desktop-Updater' },
    redirect: 'follow',
    signal: options.signal,
  })

  if (!res.ok || !res.body) {
    throw new Error(`Failed to download update asset (HTTP ${res.status})`)
  }

  const headerLen = Number(res.headers.get('content-length') || 0)
  const totalBytes = headerLen > 0 ? headerLen : (options.expectedSize ?? 0)
  let downloadedBytes = 0
  let lastReportedPercent = -1

  const hash = crypto.createHash('sha256')
  const writeStream = fs.createWriteStream(partPath)

  try {
    const reader = res.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue

      const buf = Buffer.from(value)
      hash.update(buf)
      downloadedBytes += buf.length

      if (!writeStream.write(buf)) {
        await new Promise<void>((resolve, reject) => {
          writeStream.once('drain', resolve)
          writeStream.once('error', reject)
        })
      }

      if (totalBytes > 0 && options.onProgress) {
        const percent = Math.min(99, Math.max(0, Math.round((downloadedBytes / totalBytes) * 100)))
        if (percent !== lastReportedPercent) {
          lastReportedPercent = percent
          options.onProgress(percent)
        }
      }
    }

    await new Promise<void>((resolve, reject) => {
      writeStream.once('error', reject)
      writeStream.end(() => resolve())
    })

    if (options.expectedSha256) {
      const actualSha = hash.digest('hex').toLowerCase()
      if (actualSha !== options.expectedSha256.toLowerCase()) {
        throw new Error(
          `Update integrity check failed (expected SHA-256 ${options.expectedSha256.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…)`,
        )
      }
    }

    if (fs.existsSync(options.destPath)) {
      fs.unlinkSync(options.destPath)
    }
    fs.renameSync(partPath, options.destPath)
    options.onProgress?.(100)
    return options.destPath
  } catch (err) {
    try {
      writeStream.destroy()
    } catch { /* ignore */ }
    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath)
    } catch { /* ignore */ }
    throw err
  }
}
