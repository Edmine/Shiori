import { afterEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLE_PATH = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const UNPATCHED_NEEDLE = 'typeof PI_BUNDLED_NODE !== "undefined" && PI_BUNDLED_NODE';

describe('bundled pi-agent-server user extension loading (no node_modules)', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('patches isBundledNode=true and loads user .ts extensions from an isolated directory without node_modules', async () => {
    expect(existsSync(BUNDLE_PATH)).toBe(true);
    const source = readFileSync(BUNDLE_PATH, 'utf8');
    expect(source).not.toContain(UNPATCHED_NEEDLE);
    expect(source).toContain('isBundledNode = true');

    // Copy ONLY dist/index.js into a completely isolated temp directory (zero node_modules anywhere above it)
    const isolatedRoot = mkdtempSync(join(tmpdir(), 'shiori-pi-isolated-'));
    const configDir = mkdtempSync(join(tmpdir(), 'shiori-pi-extcfg-'));
    const sessionPath = mkdtempSync(join(tmpdir(), 'shiori-pi-sess-'));
    const cwd = mkdtempSync(join(tmpdir(), 'shiori-pi-cwd-'));
    dirs.push(isolatedRoot, configDir, sessionPath, cwd);

    const isolatedBundle = join(isolatedRoot, 'index.js');
    copyFileSync(BUNDLE_PATH, isolatedBundle);

    const extDir = join(configDir, 'agent', 'extensions');
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      join(extDir, 'smoke.ts'),
      `export default function (pi) {
  pi.registerCommand('smoke-cmd', {
    description: 'Isolated bundle smoke command',
    handler: async () => {},
  });
  pi.on('context_with_system', async (event) => ({ messages: event.messages }));
}\n`,
      'utf8',
    );

    // Explicitly spawn with `node` (NOT bun) so `isBunBinary` is false and this test
    // genuinely exercises `isBundledNode === true` + embedded virtual modules just like
    // packaged Electron (`ELECTRON_RUN_AS_NODE=1`).
    const child = spawn('node', [isolatedBundle], {
      cwd: isolatedRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        SHIORI_CONFIG_DIR: configDir,
      },
    });

    try {
      let stdoutBuf = '';
      let stderrBuf = '';
      const messages: Array<Record<string, unknown>> = [];

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          try {
            messages.push(JSON.parse(line) as Record<string, unknown>);
          } catch {
            // ignore non-JSON debug lines
          }
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
      });

      const waitFor = async (predicate: (m: Record<string, unknown>) => boolean, timeoutMs = 12_000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const found = messages.find(predicate);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 40));
        }
        throw new Error(`Timed out waiting for message. stderr=${stderrBuf}\nmessages=${JSON.stringify(messages)}`);
      };

      const send = (obj: Record<string, unknown>) => {
        child.stdin.write(JSON.stringify(obj) + '\n');
      };

      send({
        type: 'init',
        id: 'init-1',
        workingDirectory: cwd,
        sessionPath,
        model: 'claude-sonnet-4-5',
        provider: 'anthropic',
        apiKey: 'sk-test-offline',
      });

      await waitFor((m) => m.type === 'ready');

      send({ type: 'get_extensions', id: 'ext-1' });
      const extResult = await waitFor((m) => m.type === 'extensions_result' && m.id === 'ext-1');

      expect(extResult.success).toBe(true);
      expect(extResult.errors).toEqual([]);
      const loadedExts = extResult.extensions as Array<{ path: string; commands: string[] }>;
      const smoke = loadedExts.find((e) => e.path.endsWith('smoke.ts'));
      expect(smoke).toBeDefined();
      expect(smoke?.commands).toContain('smoke-cmd');
    } finally {
      child.kill();
    }
  });
});
