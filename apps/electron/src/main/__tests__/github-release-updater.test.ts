import { afterEach, describe, expect, it } from 'bun:test'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  compareSemver,
  downloadReleaseAsset,
  fetchLatestGithubRelease,
  normalizeVersion,
  parseSha256Sums,
  selectReleaseAsset,
  verifyExistingDownload,
} from '../github-release-updater'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('github-release-updater pure helpers', () => {
  it('normalizes and compares SemVer versions accurately', () => {
    expect(normalizeVersion('v0.2.3')).toBe('0.2.3')
    expect(compareSemver('v0.2.3', '0.2.2')).toBe(1)
    expect(compareSemver('0.2.2', 'v0.2.2')).toBe(0)
    expect(compareSemver('0.2.1', '0.2.2')).toBe(-1)
    expect(compareSemver('0.3.0', '0.2.18')).toBe(1)
    expect(compareSemver('0.3.0', '0.3.0-beta.1')).toBe(1)
  })

  it('parses SHA256SUMS.txt lines with standard and binary-asterisk formats', () => {
    const hashA = 'a'.repeat(64)
    const hashB = 'B'.repeat(64)
    const sums = parseSha256Sums([
      `${hashA}  Shiori-Setup-0.2.3-x64.exe`,
      `${hashB} *./Shiori-0.2.3-arm64.dmg`,
      'invalid-line',
    ].join('\n'))

    expect(sums.get('Shiori-Setup-0.2.3-x64.exe')).toBe(hashA)
    expect(sums.get('Shiori-0.2.3-arm64.dmg')).toBe('b'.repeat(64))
    expect(sums.size).toBe(2)
  })

  it('selects the right platform asset for Windows installer, Windows portable, macOS, and Linux', () => {
    const assets = [
      { name: 'Shiori-Setup-0.2.3-x64.exe', browser_download_url: 'https://example.com/setup.exe' },
      { name: 'Shiori-0.2.3-win-x64.zip', browser_download_url: 'https://example.com/win.zip' },
      { name: 'Shiori-0.2.3-arm64.dmg', browser_download_url: 'https://example.com/arm64.dmg' },
      { name: 'Shiori-0.2.3-x64.AppImage', browser_download_url: 'https://example.com/linux.AppImage' },
      { name: 'SHA256SUMS.txt', browser_download_url: 'https://example.com/SHA256SUMS.txt' },
    ]

    expect(selectReleaseAsset(assets, { platform: 'win32', arch: 'x64', isPortable: false })?.name)
      .toBe('Shiori-Setup-0.2.3-x64.exe')
    expect(selectReleaseAsset(assets, { platform: 'win32', arch: 'x64', isPortable: true })?.name)
      .toBe('Shiori-0.2.3-win-x64.zip')
    expect(selectReleaseAsset(assets, { platform: 'darwin', arch: 'arm64' })?.name)
      .toBe('Shiori-0.2.3-arm64.dmg')
    expect(selectReleaseAsset(assets, { platform: 'linux', arch: 'x64' })?.name)
      .toBe('Shiori-0.2.3-x64.AppImage')
  })
})

describe('fetchLatestGithubRelease & downloadReleaseAsset', () => {
  it('resolves latest release metadata and matches expected SHA-256 from SHA256SUMS.txt', async () => {
    const expectedHash = 'c'.repeat(64)
    const fakeFetch = (async (url: string | URL) => {
      const s = String(url)
      if (s.includes('/releases/latest')) {
        return new Response(JSON.stringify({
          tag_name: 'v0.2.3',
          html_url: 'https://github.com/Edmine/Shiori/releases/tag/v0.2.3',
          assets: [
            { name: 'Shiori-Setup-0.2.3-x64.exe', browser_download_url: 'https://dl.example.com/setup.exe', size: 1234 },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://dl.example.com/SHA256SUMS.txt' },
          ],
        }), { status: 200 })
      }
      if (s.includes('SHA256SUMS.txt')) {
        return new Response(`${expectedHash}  Shiori-Setup-0.2.3-x64.exe\n`, { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const resolved = await fetchLatestGithubRelease({
      repo: 'Edmine/Shiori',
      target: { platform: 'win32', arch: 'x64' },
      fetchImpl: fakeFetch,
    })

    expect(resolved).not.toBeNull()
    expect(resolved!.version).toBe('0.2.3')
    expect(resolved!.asset.name).toBe('Shiori-Setup-0.2.3-x64.exe')
    expect(resolved!.expectedSha256).toBe(expectedHash)
  })

  it('streams download, reports progress, verifies SHA-256, and rejects tampered payloads', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shiori-updater-'))
    tempDirs.push(dir)

    const payload = Buffer.from('shiori-installer-binary-payload-'.repeat(200))
    const goodSha = crypto.createHash('sha256').update(payload).digest('hex')
    const destPath = path.join(dir, 'Shiori-Setup-0.2.3-x64.exe')

    const makeStreamFetch = () => (async () => new Response(payload, {
      status: 200,
      headers: { 'content-length': String(payload.length) },
    })) as unknown as typeof fetch

    const percents: number[] = []
    await downloadReleaseAsset({
      url: 'https://dl.example.com/setup.exe',
      destPath,
      expectedSha256: goodSha,
      onProgress: (p) => percents.push(p),
      fetchImpl: makeStreamFetch(),
    })

    expect(fs.existsSync(destPath)).toBe(true)
    expect(percents.at(-1)).toBe(100)
    expect(await verifyExistingDownload(destPath, goodSha)).toBe(true)
    expect(await verifyExistingDownload(destPath, '0'.repeat(64))).toBe(false)

    // Tampered SHA-256 must fail and clean up temp file
    const badPath = path.join(dir, 'bad.exe')
    await expect(downloadReleaseAsset({
      url: 'https://dl.example.com/setup.exe',
      destPath: badPath,
      expectedSha256: 'f'.repeat(64),
      fetchImpl: makeStreamFetch(),
    })).rejects.toThrow(/integrity check failed/i)
    expect(fs.existsSync(badPath)).toBe(false)
    expect(fs.existsSync(`${badPath}.part`)).toBe(false)
  })
})
