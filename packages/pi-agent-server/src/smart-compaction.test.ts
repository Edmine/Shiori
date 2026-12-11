import { describe, expect, it } from 'bun:test';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type {
  ExtensionAPI,
  FileOperations,
  InlineExtension,
  SessionBeforeCompactEvent,
  SessionEntry,
} from '@earendil-works/pi-coding-agent';
import {
  SHIORI_SMART_COMPACTION_EXTENSION_NAME,
  buildSmartCompactionPrompt,
  createSmartCompaction,
  serializeForSmartCompaction,
} from './smart-compaction.ts';

function userMsg(text: string, ts = 1): AgentMessage {
  return { role: 'user', content: text, timestamp: ts } as unknown as AgentMessage;
}

function assistantMsg(blocks: unknown[], ts = 2): AgentMessage {
  return { role: 'assistant', content: blocks, timestamp: ts } as unknown as AgentMessage;
}

function toolResultMsg(toolCallId: string, toolName: string, text: string, isError = false, ts = 3): AgentMessage {
  return {
    role: 'toolResult',
    toolCallId,
    toolName,
    content: [{ type: 'text', text }],
    isError,
    timestamp: ts,
  } as unknown as AgentMessage;
}

function makeFileOps(read: string[] = [], edited: string[] = [], written: string[] = []): FileOperations {
  return { read: new Set(read), edited: new Set(edited), written: new Set(written) };
}

function loadInlineHandlers(extension: InlineExtension): Map<string, Array<(event: unknown, ctx: unknown) => unknown>> {
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const pi = {
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => {};
    },
  } as unknown as ExtensionAPI;
  const factory = typeof extension === 'function' ? extension : extension.factory;
  void factory(pi);
  return handlers;
}

function makeBeforeCompactEvent(overrides: Partial<SessionBeforeCompactEvent['preparation']> & {
  customInstructions?: string;
  aborted?: boolean;
  reason?: 'manual' | 'threshold' | 'overflow';
} = {}): SessionBeforeCompactEvent {
  const controller = new AbortController();
  if (overrides.aborted) controller.abort();
  return {
    type: 'session_before_compact',
    reason: overrides.reason ?? 'threshold',
    willRetry: false,
    customInstructions: overrides.customInstructions,
    signal: controller.signal,
    branchEntries: [],
    preparation: {
      firstKeptEntryId: overrides.firstKeptEntryId ?? 'entry-kept-1',
      messagesToSummarize: overrides.messagesToSummarize ?? [
        userMsg('Keep the UI paper-minimalist and never add external CDN links.'),
        assistantMsg([{ type: 'text', text: 'Understood, using pure inline tokens only.' }]),
      ],
      turnPrefixMessages: overrides.turnPrefixMessages ?? [],
      isSplitTurn: overrides.isSplitTurn ?? false,
      tokensBefore: overrides.tokensBefore ?? 48_000,
      previousSummary: overrides.previousSummary,
      fileOps: overrides.fileOps ?? makeFileOps(['README.md'], ['src/app.ts']),
      settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 },
    },
  };
}

describe('serializeForSmartCompaction', () => {
  it('omits verbose thinking chains, compacts huge tool args, and preserves error tails', () => {
    const hugeWriteBody = 'const x = 1;\n'.repeat(200);
    const hugeError = `header\n${'filler line\n'.repeat(200)}FATAL_STACK_TAIL: TypeError at line 99`;

    const msgs: AgentMessage[] = [
      userMsg('Fix the crash in parser.ts'),
      assistantMsg([
        { type: 'thinking', thinking: 'SECRET_HUGE_THINKING_CHAIN '.repeat(300) },
        { type: 'text', text: 'I will inspect and update parser.ts.' },
        {
          type: 'toolCall',
          id: 'tc1',
          name: 'write',
          arguments: { path: 'src/parser.ts', content: hugeWriteBody, _displayName: 'Write', _intent: 'ignore me' },
        },
      ]),
      toolResultMsg('tc1', 'bash', hugeError, true),
    ];

    const { transcript } = serializeForSmartCompaction(msgs);
    expect(transcript).not.toContain('SECRET_HUGE_THINKING_CHAIN');
    expect(transcript).not.toContain('_displayName');
    expect(transcript).toContain('I will inspect and update parser.ts.');
    expect(transcript).toContain('src/parser.ts');
    expect(transcript).toContain('FATAL_STACK_TAIL: TypeError at line 99');
  });
});

describe('buildSmartCompactionPrompt', () => {
  it('includes all 6 anti-amnesia slots, previous summary, custom instructions, and file inventory', () => {
    const prompt = buildSmartCompactionPrompt({
      transcript: '[User]: Refactor context engine',
      previousSummary: '## Immutable Constraints & User Goal\n- Keep latency low',
      customInstructions: 'Focus on token budget numbers',
      fileLists: { readFiles: ['docs/spec.md'], modifiedFiles: ['src/context-optimizer.ts'] },
    });

    expect(prompt).toContain('## Immutable Constraints & User Goal');
    expect(prompt).toContain('## Key Decisions & Rejected Approaches');
    expect(prompt).toContain('## Active Files & Code State');
    expect(prompt).toContain('## Progress & Completed Work');
    expect(prompt).toContain('## Observed Errors & Root Causes');
    expect(prompt).toContain('## Next Steps & Open Questions');
    expect(prompt).toContain('<previous-summary>');
    expect(prompt).toContain('Focus on token budget numbers');
    expect(prompt).toContain('src/context-optimizer.ts');
  });
});

describe('createSmartCompaction extension', () => {
  const validSummary = [
    '## Immutable Constraints & User Goal',
    '- Preserve paper-minimalist design; never use external CDN scripts.',
    '## Key Decisions & Rejected Approaches',
    '- Chose epoch-batched observation masking to keep prompt cache intact.',
    '## Active Files & Code State',
    '- Modified `src/app.ts` to add context optimizer.',
  ].join('\n');

  it('intercepts session_before_compact with fast summary and appends canonical file tags', async () => {
    let calls = 0;
    const sc = createSmartCompaction({
      runFastSummary: async () => {
        calls++;
        return validSummary;
      },
    });
    expect(sc.extension).toMatchObject({ name: SHIORI_SMART_COMPACTION_EXTENSION_NAME, hidden: true });

    const handlers = loadInlineHandlers(sc.extension);
    const beforeCompact = handlers.get('session_before_compact')![0]!;
    const res = (await beforeCompact(makeBeforeCompactEvent(), {})) as {
      compaction: { summary: string; firstKeptEntryId: string; tokensBefore: number; details: { readFiles: string[]; modifiedFiles: string[] } };
    };

    expect(calls).toBe(1);
    expect(res).toBeDefined();
    expect(res.compaction.firstKeptEntryId).toBe('entry-kept-1');
    expect(res.compaction.tokensBefore).toBe(48_000);
    expect(res.compaction.summary).toContain('## Immutable Constraints & User Goal');
    expect(res.compaction.summary).toContain('<read-files>\nREADME.md\n</read-files>');
    expect(res.compaction.summary).toContain('<modified-files>\nsrc/app.ts\n</modified-files>');
    expect(res.compaction.details).toEqual({ readFiles: ['README.md'], modifiedFiles: ['src/app.ts'] });
    expect(sc.getStats().handledCompactions).toBe(1);
  });

  it('falls back cleanly to Pi native compaction when fast summary fails, is empty, or is aborted', async () => {
    const scFail = createSmartCompaction({
      runFastSummary: async () => null,
    });
    const hFail = loadInlineHandlers(scFail.extension).get('session_before_compact')![0]!;
    expect(await hFail(makeBeforeCompactEvent(), {})).toBeUndefined();
    expect(scFail.getStats().nativeFallbacks).toBe(1);

    const scShort = createSmartCompaction({
      runFastSummary: async () => 'too short',
    });
    const hShort = loadInlineHandlers(scShort.extension).get('session_before_compact')![0]!;
    expect(await hShort(makeBeforeCompactEvent(), {})).toBeUndefined();
    expect(scShort.getStats().nativeFallbacks).toBe(1);

    const scAbort = createSmartCompaction({
      runFastSummary: async () => validSummary,
    });
    const hAbort = loadInlineHandlers(scAbort.extension).get('session_before_compact')![0]!;
    expect(await hAbort(makeBeforeCompactEvent({ aborted: true }), {})).toBeUndefined();
  });

  it('pre-warms in background at agent_end and serves instant 0-LLM shadow cache hit', async () => {
    // Build a realistic branch where findCutPoint yields a deterministic firstKeptEntryId
    const branch: SessionEntry[] = [];
    for (let i = 0; i < 10; i++) {
      branch.push({
        type: 'message',
        id: `entry-${i}`,
        parentId: i === 0 ? null : `entry-${i - 1}`,
        timestamp: new Date(1000 + i * 1000).toISOString(),
        message: i % 2 === 0
          ? userMsg(`User turn ${i}: ${'detail '.repeat(120)}`, i)
          : assistantMsg([{ type: 'text', text: `Assistant reply ${i}: ${'analysis '.repeat(120)}` }], i),
      } as unknown as SessionEntry);
    }

    let fastCalls = 0;
    const sc = createSmartCompaction({
      prewarmRatio: 0.60,
      runFastSummary: async () => {
        fastCalls++;
        return validSummary;
      },
      getSessionAccess: () => ({
        getBranch: () => branch,
        // 70% of effective trigger (100_000 - 16_000 = 84_000 → ~58_800)
        getContextUsage: () => ({ tokens: 60_000, contextWindow: 100_000 }),
        getCompactionSettings: () => ({ enabled: true, reserveTokens: 16_000, keepRecentTokens: 1_500 }),
      }),
    });

    const handlers = loadInlineHandlers(sc.extension);
    const onAgentEnd = handlers.get('agent_end')![0]!;
    const onBeforeCompact = handlers.get('session_before_compact')![0]!;

    // Trigger background pre-warm and flush microtasks
    onAgentEnd({ type: 'agent_end' }, {});
    await new Promise((r) => setTimeout(r, 20));

    expect(fastCalls).toBe(1);
    expect(sc.getStats().shadowPrewarmsCompleted).toBe(1);

    // Find which entry findCutPoint actually selected by inspecting the branch slice
    // Since keepRecentTokens=1500 and each entry is ~250 tokens, findCutPoint keeps the last ~5 entries.
    // Test both exact hit and incremental delta merge by reading the exact cut via a second compaction check:
    const { findCutPoint } = await import('@earendil-works/pi-coding-agent');
    const cut = findCutPoint(branch, 0, branch.length, 1_500);
    const expectedFirstKept = (branch[cut.firstKeptEntryIndex] as { id: string }).id;
    const expectedMessages = branch
      .slice(0, cut.isSplitTurn ? cut.turnStartIndex : cut.firstKeptEntryIndex)
      .map((e) => (e as { message: AgentMessage }).message);

    // Exact shadow cache hit: 0 additional LLM calls!
    const exactRes = (await onBeforeCompact(
      makeBeforeCompactEvent({
        firstKeptEntryId: expectedFirstKept,
        messagesToSummarize: expectedMessages,
      }),
      {},
    )) as { compaction: { summary: string } };

    expect(exactRes).toBeDefined();
    expect(fastCalls).toBe(1); // No extra LLM call!
    expect(sc.getStats().shadowCacheHits).toBe(1);
    expect(exactRes.compaction.summary).toContain('Immutable Constraints');
  });

  it('uses incremental delta merge when compaction arrives with extra trailing messages after shadow pre-warm', async () => {
    const branch: SessionEntry[] = [];
    for (let i = 0; i < 8; i++) {
      branch.push({
        type: 'message',
        id: `e-${i}`,
        parentId: i === 0 ? null : `e-${i - 1}`,
        timestamp: new Date(1000 + i * 1000).toISOString(),
        message: i % 2 === 0
          ? userMsg(`Turn ${i}: ${'alpha '.repeat(120)}`, i)
          : assistantMsg([{ type: 'text', text: `Reply ${i}: ${'beta '.repeat(120)}` }], i),
      } as unknown as SessionEntry);
    }

    const receivedPrompts: string[] = [];
    const sc = createSmartCompaction({
      prewarmRatio: 0.60,
      runFastSummary: async (prompt) => {
        receivedPrompts.push(prompt);
        return validSummary;
      },
      getSessionAccess: () => ({
        getBranch: () => branch,
        getContextUsage: () => ({ tokens: 65_000, contextWindow: 100_000 }),
        getCompactionSettings: () => ({ enabled: true, reserveTokens: 16_000, keepRecentTokens: 600 }),
      }),
    });

    const handlers = loadInlineHandlers(sc.extension);
    handlers.get('agent_end')![0]!({ type: 'agent_end' }, {});
    await new Promise((r) => setTimeout(r, 20));
    expect(receivedPrompts.length).toBe(1);

    const { findCutPoint } = await import('@earendil-works/pi-coding-agent');
    const cut = findCutPoint(branch, 0, branch.length, 600);
    const baseMsgs = branch
      .slice(0, cut.isSplitTurn ? cut.turnStartIndex : cut.firstKeptEntryIndex)
      .map((e) => (e as { message: AgentMessage }).message);

    // Compaction arrives with 2 extra trailing messages beyond what shadow cache covered
    const extendedMsgs = [
      ...baseMsgs,
      userMsg('New trailing delta requirement: keep JSON output strict'),
      assistantMsg([{ type: 'text', text: 'Added strict JSON validation.' }]),
    ];

    const res = await handlers.get('session_before_compact')![0]!(
      makeBeforeCompactEvent({
        firstKeptEntryId: 'e-newer-kept',
        messagesToSummarize: extendedMsgs,
      }),
      {},
    );

    expect(res).toBeDefined();
    expect(receivedPrompts.length).toBe(2);
    // Second prompt should merge ONLY the trailing delta onto the cached shadow summary!
    expect(receivedPrompts[1]).toContain('<previous-summary>');
    expect(receivedPrompts[1]).toContain('New trailing delta requirement');
    expect(receivedPrompts[1]).not.toContain('Turn 0:');
    expect(sc.getStats().shadowIncrementalHits).toBe(1);
  });
});
