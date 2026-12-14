import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveCraftAgentDir, resolveUserAgentDir } from './agent-dir.ts';

describe('resolveCraftAgentDir', () => {
  const dirs: string[] = [];
  let savedShioriConfigDir: string | undefined;
  let savedCraftConfigDir: string | undefined;
  let savedDisableExtensions: string | undefined;
  let isolatedConfigDir: string;

  beforeEach(() => {
    savedShioriConfigDir = process.env.SHIORI_CONFIG_DIR;
    savedCraftConfigDir = process.env.CRAFT_CONFIG_DIR;
    savedDisableExtensions = process.env.SHIORI_DISABLE_EXTENSIONS;
    isolatedConfigDir = mkdtempSync(join(tmpdir(), 'shiori-cfg-'));
    dirs.push(isolatedConfigDir);
    process.env.SHIORI_CONFIG_DIR = isolatedConfigDir;
    delete process.env.CRAFT_CONFIG_DIR;
    delete process.env.SHIORI_DISABLE_EXTENSIONS;
  });

  afterEach(() => {
    if (savedShioriConfigDir === undefined) delete process.env.SHIORI_CONFIG_DIR;
    else process.env.SHIORI_CONFIG_DIR = savedShioriConfigDir;

    if (savedCraftConfigDir === undefined) delete process.env.CRAFT_CONFIG_DIR;
    else process.env.CRAFT_CONFIG_DIR = savedCraftConfigDir;

    if (savedDisableExtensions === undefined) delete process.env.SHIORI_DISABLE_EXTENSIONS;
    else process.env.SHIORI_DISABLE_EXTENSIONS = savedDisableExtensions;

    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('uses an empty folder under the session path when <config>/agent does not exist', () => {
    const sessionPath = mkdtempSync(join(tmpdir(), 'craft-pi-session-'));
    dirs.push(sessionPath);
    const agentDir = resolveCraftAgentDir({ sessionPath });
    expect(agentDir).toBe(join(sessionPath, '.pi-agent'));
    expect(existsSync(agentDir)).toBe(true);
    expect(readdirSync(agentDir)).toEqual([]);
    // Must NEVER auto-create <config>/agent
    expect(existsSync(resolveUserAgentDir())).toBe(false);
  });

  it('prefers an agentDir sent by the host even when <config>/agent exists', () => {
    const root = mkdtempSync(join(tmpdir(), 'craft-pi-host-'));
    dirs.push(root);
    mkdirSync(join(isolatedConfigDir, 'agent', 'extensions'), { recursive: true });
    const agentDir = resolveCraftAgentDir({
      agentDir: join(root, 'host-agent'),
      sessionPath: join(root, 'session'),
    });
    expect(agentDir).toBe(join(root, 'host-agent'));
    expect(existsSync(agentDir)).toBe(true);
  });

  it('gives sessionless agents one per-process temp folder, never the global ~/.pi/agent', () => {
    const first = resolveCraftAgentDir({ sessionPath: '' });
    const second = resolveCraftAgentDir({});
    expect(second).toBe(first);
    expect(realpathSync(first).startsWith(realpathSync(tmpdir()))).toBe(true);
    expect(existsSync(first)).toBe(true);
  });

  it('resolves <config>/agent for main sessions once the directory exists', () => {
    const sessionPath = mkdtempSync(join(tmpdir(), 'craft-pi-session-'));
    dirs.push(sessionPath);
    mkdirSync(join(isolatedConfigDir, 'agent', 'extensions'), { recursive: true });

    const agentDir = resolveCraftAgentDir({ sessionPath });
    expect(agentDir).toBe(join(isolatedConfigDir, 'agent'));
  });

  it('keeps ephemeral utility sessions isolated even when <config>/agent exists', () => {
    const sessionPath = mkdtempSync(join(tmpdir(), 'craft-pi-session-'));
    dirs.push(sessionPath);
    mkdirSync(join(isolatedConfigDir, 'agent', 'extensions'), { recursive: true });

    const agentDir = resolveCraftAgentDir({ sessionPath, purpose: 'ephemeral' });
    expect(agentDir).toBe(join(sessionPath, '.pi-agent'));
  });

  it('bypasses <config>/agent when SHIORI_DISABLE_EXTENSIONS=1', () => {
    const sessionPath = mkdtempSync(join(tmpdir(), 'craft-pi-session-'));
    dirs.push(sessionPath);
    mkdirSync(join(isolatedConfigDir, 'agent', 'extensions'), { recursive: true });
    process.env.SHIORI_DISABLE_EXTENSIONS = '1';

    const agentDir = resolveCraftAgentDir({ sessionPath });
    expect(agentDir).toBe(join(sessionPath, '.pi-agent'));
  });
});
