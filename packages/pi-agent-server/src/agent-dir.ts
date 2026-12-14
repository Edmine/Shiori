import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Resolve Shiori's config directory.
 * Keep in sync with `resolveConfigDir` in `packages/shared/src/config/paths.ts`:
 * SHIORI_CONFIG_DIR > CRAFT_CONFIG_DIR > `<home>/.shiori`.
 */
export function resolveShioriConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  const override = env.SHIORI_CONFIG_DIR?.trim() || env.CRAFT_CONFIG_DIR?.trim();
  return override ? override : join(home, '.shiori');
}

/**
 * Expected path of the opt-in user-level Pi agent directory (`<config>/agent`).
 * Never created automatically — existence is the sole opt-in toggle.
 */
export function resolveUserAgentDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return join(resolveShioriConfigDir(env, home), 'agent');
}

function isExistingDirectory(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export interface ResolveCraftAgentDirOptions {
  agentDir?: string;
  sessionPath?: string;
  /**
   * Session purpose: `'main'` chat sessions opt into `<config>/agent` when present;
   * `'ephemeral'` utility sessions (call_llm, titles, summaries) always stay isolated
   * so user extensions cannot accidentally corrupt utility prompts or JSON outputs.
   */
  purpose?: 'main' | 'ephemeral';
  env?: NodeJS.ProcessEnv;
  home?: string;
}

/**
 * Pi `agentDir` for Shiori / Craft sessions.
 *
 * Resolution priority:
 *   1. `options.agentDir`               (explicit host override — always wins)
 *   2. `<config>/agent`                 (user-level opt-in, ONLY when it already exists,
 *                                        `purpose !== 'ephemeral'`, and not disabled via
 *                                        `SHIORI_DISABLE_EXTENSIONS=1`)
 *   3. `<sessionPath>/.pi-agent`        (empty per-session directory)
 *   4. per-process temporary directory  (sessionless fallback)
 *
 * Never resolves `~/.pi/agent` (the user's global Pi CLI setup) and never creates
 * `<config>/agent` if it does not already exist.
 */
export function resolveCraftAgentDir(options: ResolveCraftAgentDirOptions): string {
  if (options.agentDir) {
    mkdirSync(options.agentDir, { recursive: true });
    return options.agentDir;
  }

  const env = options.env ?? process.env;
  const extensionsDisabled = env.SHIORI_DISABLE_EXTENSIONS === '1';
  if (options.purpose !== 'ephemeral' && !extensionsDisabled) {
    const userAgentDir = resolveUserAgentDir(env, options.home);
    if (isExistingDirectory(userAgentDir)) {
      return userAgentDir;
    }
  }

  const dir = options.sessionPath
    ? join(options.sessionPath, '.pi-agent')
    : processScratchAgentDir();
  mkdirSync(dir, { recursive: true });
  return dir;
}

let scratchAgentDir: string | undefined;

function processScratchAgentDir(): string {
  if (!scratchAgentDir) {
    const dir = mkdtempSync(join(tmpdir(), 'craft-pi-agent-'));
    scratchAgentDir = dir;
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  }
  return scratchAgentDir;
}
