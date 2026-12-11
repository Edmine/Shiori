import { describe, expect, it } from 'bun:test';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ExtensionAPI, InlineExtension } from '@earendil-works/pi-coding-agent';
import {
  SHIORI_CONTEXT_OPTIMIZER_EXTENSION_NAME,
  computeSafeCutoffIndex,
  createContextOptimizer,
  createInitialOptimizerState,
  foldLargeToolText,
  optimizeContextMessages,
  pruneMessagesForSummarization,
  stripStaleVolatileBlocks,
} from './context-optimizer.ts';

function userMsg(text: string, ts = 1): AgentMessage {
  return { role: 'user', content: text, timestamp: ts } as unknown as AgentMessage;
}

function assistantToolMsg(
  calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>,
  text = '',
  ts = 2,
): AgentMessage {
  const content: unknown[] = [];
  if (text) content.push({ type: 'text', text });
  for (const c of calls) {
    content.push({ type: 'toolCall', id: c.id, name: c.name, arguments: c.arguments });
  }
  return { role: 'assistant', content, timestamp: ts } as unknown as AgentMessage;
}

function toolResultMsg(
  toolCallId: string,
  toolName: string,
  text: string,
  opts: { isError?: boolean; includeImage?: boolean; ts?: number } = {},
): AgentMessage {
  const content: unknown[] = [{ type: 'text', text }];
  if (opts.includeImage) {
    content.push({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' });
  }
  return {
    role: 'toolResult',
    toolCallId,
    toolName,
    content,
    isError: Boolean(opts.isError),
    timestamp: opts.ts ?? 3,
  } as unknown as AgentMessage;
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

describe('stripStaleVolatileBlocks (L0)', () => {
  it('strips per-turn volatile blocks while preserving user text and stable developer context', () => {
    const raw = [
      "**USER'S DATE AND TIME: Friday, December 11, 2026 at 03:27 PM GMT+8; ISO: 2026-12-11T07:27:25.103Z** - Use this as the current “now” for relative-date reasoning.",
      '',
      '<session_state>',
      'sessionId: 261211-steady-ridge',
      'permissionMode: execute',
      'plansFolderPath: /tmp/plans',
      'dataFolderPath: /tmp/data',
      '</session_state>',
      '',
      '<sources>',
      'Active: none',
      'Inactive: bonjour (needs auth)',
      '</sources>',
      '',
      '<developer_context kind="git_repository" scope="volatile">',
      'branch: shiori',
      'worktreeState: clean',
      '</developer_context>',
      '',
      '<creative_lens id="poetic" name="Poetic">',
      'ACTIVE LENS: Poetic & Negative-Space',
      '</creative_lens>',
      '',
      '<developer_context kind="git_repository" scope="stable">',
      'repoRoot: /repo',
      '</developer_context>',
      '',
      'Please optimize the compaction algorithm.',
    ].join('\n');

    const res = stripStaleVolatileBlocks(raw);
    expect(res).not.toBeNull();
    expect(res!.text).toContain('Please optimize the compaction algorithm.');
    expect(res!.text).toContain('scope="stable"');
    expect(res!.text).not.toContain('<session_state>');
    expect(res!.text).not.toContain('<sources>');
    expect(res!.text).not.toContain('scope="volatile"');
    expect(res!.text).not.toContain('<creative_lens');
    expect(res!.text).not.toContain("USER'S DATE AND TIME:");
    expect(res!.savedTokens).toBeGreaterThan(50);
  });

  it('returns null for clean user messages without volatile blocks', () => {
    expect(stripStaleVolatileBlocks('Just a plain question about TypeScript')).toBeNull();
  });
});

describe('foldLargeToolText (L1)', () => {
  it('folds bulky aged tool output to head + tail while keeping long_responses archive pointer', () => {
    const lines = Array.from({ length: 120 }, (_, i) =>
      i === 55
        ? 'Full data saved to: D:\\ClaudeWork\\sessions\\s1\\long_responses\\dump.txt'
        : `line-${i}: ${'x'.repeat(60)}`,
    );
    const res = foldLargeToolText(lines.join('\n'), 'bash', { thresholdTokens: 400 });
    expect(res).not.toBeNull();
    expect(res!.text).toContain('line-0:');
    expect(res!.text).toContain('line-119:');
    expect(res!.text).toContain('Context trimmed:');
    expect(res!.text).toContain('long_responses\\dump.txt');
    expect(res!.savedTokens).toBeGreaterThan(500);
  });

  it('preserves deeper tail for error outputs so stack traces stay visible', () => {
    const lines = Array.from({ length: 100 }, (_, i) => `frame-${i}: ${'err '.repeat(15)}`);
    const res = foldLargeToolText(lines.join('\n'), 'bash', {
      isError: true,
      thresholdTokens: 400,
      headLines: 5,
      tailLines: 5,
      errorTailLines: 20,
    });
    expect(res).not.toBeNull();
    expect(res!.text).toContain('frame-0:');
    expect(res!.text).toContain('frame-80:');
    expect(res!.text).toContain('frame-99:');
    expect(res!.text).not.toContain('frame-40:');
  });
});

describe('optimizeContextMessages (Epoch-Batched L0 + L1)', () => {
  it('keeps recent turns protected and folds superseded file reads + aged outputs in one cache-friendly batch', () => {
    const bigFileBody = Array.from({ length: 120 }, (_, i) => `export const row${i} = "${'a'.repeat(50)}";`).join('\n');
    const bigBashOut = Array.from({ length: 120 }, (_, i) => `log-${i}: ${'output '.repeat(12)}`).join('\n');
    const volatileWrap =
      "**USER'S DATE AND TIME: 2026-12-11**\n<session_state>\nsessionId: s1\npermissionMode: execute\n</session_state>\n<sources>\nActive: none\n</sources>\n\n";

    // Build 6 user turns; keepRecentTurns=2 leaves turns 1..4 in aged region
    const messages: AgentMessage[] = [
      // Turn 1: reads src/app.ts + runs bulky bash
      userMsg(`${volatileWrap}Turn 1: inspect app.ts`, 10),
      assistantToolMsg([
        { id: 'c1', name: 'read', arguments: { path: 'src/app.ts' } },
        { id: 'c2', name: 'bash', arguments: { command: 'bun test' } },
      ], '', 11),
      toolResultMsg('c1', 'read', bigFileBody, { includeImage: true, ts: 12 }),
      toolResultMsg('c2', 'bash', bigBashOut, { ts: 13 }),

      // Turn 2: edits src/app.ts (supersedes Turn 1's read!)
      userMsg(`${volatileWrap}Turn 2: edit app.ts`, 20),
      assistantToolMsg([{ id: 'c3', name: 'edit', arguments: { path: 'src\\app.ts' } }], '', 21),
      toolResultMsg('c3', 'edit', 'Edited src/app.ts successfully', { ts: 22 }),

      // Turn 3 (recent protected)
      userMsg(`${volatileWrap}Turn 3: check tests`, 30),
      assistantToolMsg([], 'Looks good', 31),

      // Turn 4 (recent protected — latest user message)
      userMsg(`${volatileWrap}Turn 4: final polish`, 40),
      assistantToolMsg([], 'Done', 41),
    ];

    const state = createInitialOptimizerState();
    const projected = optimizeContextMessages(messages, state, {
      keepRecentTurns: 2,
      minReclaimTokens: 1_000,
    });

    expect(projected).toBeDefined();
    expect(state.stats.compactionBatches).toBe(1);
    expect(state.stats.strippedVolatileMessages).toBeGreaterThanOrEqual(2);
    expect(state.stats.foldedSupersededReads).toBe(1);
    expect(state.stats.foldedAgedOutputs).toBe(1);
    expect(state.stats.omittedOldImages).toBe(1);

    // Turn 1 user message had volatile wrapper stripped
    expect((projected![0] as { content: string }).content).toBe('Turn 1: inspect app.ts');
    // Turn 1 read of src/app.ts was superseded by Turn 2 edit (cross-slash normalized)
    const turn1ReadText = ((projected![2] as { content: Array<{ text: string }> }).content[0]!).text;
    expect(turn1ReadText).toContain('superseded by a later edit');
    expect(turn1ReadText).toContain('src/app.ts');
    // Turn 1 old image was replaced with lightweight text marker
    expect(((projected![2] as { content: Array<{ type: string; text: string }> }).content[1]!).type).toBe('text');
    // Turn 1 bash output was head+tail folded
    const turn1BashText = ((projected![3] as { content: Array<{ text: string }> }).content[0]!).text;
    expect(turn1BashText).toContain('Context trimmed:');
    // Turn 3 & Turn 4 (recent shield) are 100% untouched
    expect(projected![7]).toBe(messages[7]);
    expect(projected![9]).toBe(messages[9]);
    // Original messages array was never mutated
    expect((messages[0] as { content: string }).content).toContain('<session_state>');

    // Prompt cache preservation: adding a small new turn below minReclaimTokens
    // MUST keep the frozen prefix byte-identical (same object references, no batch bump)
    const nextMessages: AgentMessage[] = [
      ...messages,
      userMsg('Turn 5: tiny follow-up', 50),
      assistantToolMsg([], 'Sure', 51),
    ];
    const projected2 = optimizeContextMessages(nextMessages, state, {
      keepRecentTurns: 2,
      minReclaimTokens: 5_000,
    });
    expect(projected2).toBeDefined();
    expect(state.stats.compactionBatches).toBe(1);
    for (let i = 0; i < state.frozenBoundary; i++) {
      expect(projected2![i]).toBe(projected![i]);
    }
  });

  it('resets frozen state cleanly when history shrinks after compaction', () => {
    const state = createInitialOptimizerState();
    const big = Array.from({ length: 80 }, (_, i) => `line-${i}: ${'z'.repeat(80)}`).join('\n');
    const msgs: AgentMessage[] = [
      userMsg('u1', 1),
      assistantToolMsg([{ id: 't1', name: 'bash', arguments: {} }], '', 2),
      toolResultMsg('t1', 'bash', big, { ts: 3 }),
      userMsg('u2', 4),
      userMsg('u3', 5),
    ];

    const first = optimizeContextMessages(msgs, state, { keepRecentTurns: 1, minReclaimTokens: 200 });
    expect(first).toBeDefined();
    expect(state.frozenBoundary).toBeGreaterThan(0);

    // Simulate post-compaction shortened transcript
    const compacted: AgentMessage[] = [
      { role: 'compactionSummary', summary: 'Compacted summary', timestamp: 100 } as unknown as AgentMessage,
      userMsg('u3', 5),
    ];
    const afterCompact = optimizeContextMessages(compacted, state, { keepRecentTurns: 1, minReclaimTokens: 200 });
    expect(afterCompact).toBeUndefined();
    expect(state.frozenBoundary).toBe(0);
  });

  it('computeSafeCutoffIndex returns 0 when user turns <= keepRecentTurns', () => {
    const msgs = [userMsg('u1'), userMsg('u2')];
    expect(computeSafeCutoffIndex(msgs, 4)).toBe(0);
    expect(computeSafeCutoffIndex(msgs, 1)).toBe(1);
  });

  it('pruneMessagesForSummarization strips thinking/bloated outputs unconditionally', () => {
    const big = Array.from({ length: 80 }, (_, i) => `row-${i}: ${'k'.repeat(70)}`).join('\n');
    const msgs: AgentMessage[] = [
      userMsg('read foo', 1),
      assistantToolMsg([{ id: 'r1', name: 'read', arguments: { path: 'foo.ts' } }], '', 2),
      toolResultMsg('r1', 'read', big, { ts: 3 }),
    ];
    const { messages: pruned, savedTokens } = pruneMessagesForSummarization(msgs);
    expect(savedTokens).toBeGreaterThan(500);
    expect(((pruned[2] as { content: Array<{ text: string }> }).content[0]!).text).toContain('Context trimmed:');
  });

  it('registers a hidden context extension handler', () => {
    const optimizer = createContextOptimizer({ keepRecentTurns: 1, minReclaimTokens: 100 });
    expect(optimizer.extension).toMatchObject({ name: SHIORI_CONTEXT_OPTIMIZER_EXTENSION_NAME, hidden: true });
    const handlers = loadInlineHandlers(optimizer.extension);
    expect([...handlers.keys()]).toEqual(['context']);
  });
});
