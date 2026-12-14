import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAgentSession,
  SessionManager,
  type ExtensionAPI,
  type InlineExtension,
} from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from '@earendil-works/pi-ai';
import { resolveCraftAgentDir } from './agent-dir.ts';
import { createCraftSettingsManager } from './session-settings.ts';
import {
  createCraftResourceLoader,
  createSystemPromptOverride,
} from './system-prompt-override.ts';

function makeOfflineModel(): Model<'anthropic-messages'> {
  return {
    id: 'offline-prefill-test',
    name: 'Offline Prefill',
    api: 'anthropic-messages',
    provider: 'anthropic',
    baseUrl: 'https://invalid.test',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
  };
}

describe('user-level Pi extension loading & context_with_system assistant prefill', () => {
  const dirs: string[] = [];
  let savedShioriConfigDir: string | undefined;
  let configDir: string;

  beforeEach(() => {
    savedShioriConfigDir = process.env.SHIORI_CONFIG_DIR;
    configDir = mkdtempSync(join(tmpdir(), 'shiori-ext-cfg-'));
    dirs.push(configDir);
    process.env.SHIORI_CONFIG_DIR = configDir;
  });

  afterEach(() => {
    if (savedShioriConfigDir === undefined) delete process.env.SHIORI_CONFIG_DIR;
    else process.env.SHIORI_CONFIG_DIR = savedShioriConfigDir;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('discovers user extensions & commands from <config>/agent/extensions without breaking on broken files', async () => {
    const extDir = join(configDir, 'agent', 'extensions');
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      join(extDir, 'hello.ts'),
      `export default function (pi) {
  pi.registerCommand('hello-ext', {
    description: 'Test user extension command',
    handler: async () => {},
  });
  pi.on('context_with_system', async (event) => ({ messages: event.messages }));
}\n`,
      'utf8',
    );
    writeFileSync(
      join(extDir, 'broken.ts'),
      `export default function () { throw new Error('intentional broken extension'); }\n`,
      'utf8',
    );

    const cwd = mkdtempSync(join(tmpdir(), 'shiori-ext-cwd-'));
    const sessionPath = mkdtempSync(join(tmpdir(), 'shiori-ext-sess-'));
    dirs.push(cwd, sessionPath);

    const agentDir = resolveCraftAgentDir({ sessionPath, purpose: 'main' });
    expect(agentDir).toBe(join(configDir, 'agent'));

    const loader = await createCraftResourceLoader({
      cwd,
      agentDir,
      settingsManager: createCraftSettingsManager('main'),
      systemPromptOverride: createSystemPromptOverride(),
    });

    const result = loader.getExtensions();
    expect(result.extensions.some((e) => e.path.endsWith('hello.ts'))).toBe(true);
    // Registered command is exposed on the loaded extension
    const helloExt = result.extensions.find((e) => e.path.endsWith('hello.ts'));
    expect(helloExt?.commands.has('hello-ext')).toBe(true);
    // Broken extension reports an error instead of crashing loader startup
    expect(result.errors.some((e) => e.path.endsWith('broken.ts'))).toBe(true);
  });

  it('allows context_with_system to append a trailing assistant prefill message and delivers it to the provider', async () => {
    const model = makeOfflineModel();
    const cwd = mkdtempSync(join(tmpdir(), 'shiori-prefill-cwd-'));
    const sessionPath = mkdtempSync(join(tmpdir(), 'shiori-prefill-sess-'));
    dirs.push(cwd, sessionPath);

    const capturedContexts: Array<Array<{ role: string; content: unknown }>> = [];
    const prefillText = '好的，我直接从第二段接着写：';

    const prefillExtension: InlineExtension = {
      name: 'test-prefill',
      factory: (pi: ExtensionAPI) => {
        pi.on('context_with_system', async (event) => {
          const prefillMsg: AssistantMessage = {
            role: 'assistant',
            content: [{ type: 'text', text: prefillText }],
            api: model.api,
            provider: model.provider,
            model: model.id,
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
          };
          return { messages: [...event.messages, prefillMsg] };
        });
      },
    };

    const override = createSystemPromptOverride();
    override.set('You are a concise writing partner.');

    const resourceLoader = await createCraftResourceLoader({
      cwd,
      agentDir: resolveCraftAgentDir({ sessionPath, purpose: 'main' }),
      settingsManager: createCraftSettingsManager('main'),
      systemPromptOverride: override,
      extraExtensions: [prefillExtension],
    });

    const { session } = await createAgentSession({
      cwd,
      model,
      settingsManager: createCraftSettingsManager('main'),
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader,
      tools: [],
      modelRuntime: {
        hasConfiguredAuth: () => true,
        getModel: () => model,
        getAvailableSnapshot: () => [model],
        resolveRequestAuth: async () => ({ ok: true, apiKey: 'test-key' }),
      } as any,
    });

    session.agent.streamFunction = (_m, context) => {
      capturedContexts.push(context.messages.map((m) => ({ role: m.role, content: m.content })));
      const stream = createAssistantMessageEventStream();
      const reply: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: '继续生成的内容。' }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: Date.now(),
      };
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: { ...reply, content: [], stopReason: 'pending' } });
        stream.push({ type: 'done', reason: 'stop', message: reply });
      });
      return stream;
    };

    await session.prompt('请接着写');
    await session.waitForIdle();

    expect(capturedContexts).toHaveLength(1);
    const sent = capturedContexts[0]!;
    const last = sent[sent.length - 1];
    expect(last?.role).toBe('assistant');
    expect(last?.content).toEqual([{ type: 'text', text: prefillText }]);
  });
});
