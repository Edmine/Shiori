/**
 * Shiori Smart Context Optimizer (L0 + L1) for Pi Agent sessions.
 *
 * Runs as a hidden Pi inline extension on the `context` event (projected before
 * each LLM call without mutating the persisted session transcript):
 *
 * - L0 (Boilerplate Slimming): strips stale per-turn volatile context envelopes
 *   (`<session_state>`, `<sources>`, volatile `<developer_context>`, `<creative_lens>`,
 *   date/time banner) from older user messages while always keeping the latest turn intact.
 * - L1 (Millisecond Observation Masking):
 *   1. Superseded file reads — when an earlier `read` of path P is later re-read,
 *      edited, or written, folds the obsolete full-file body to a 1-line pointer.
 *   2. Aged large tool outputs — folds bulky old `read`/`bash`/`grep`/`find`/`web_fetch`
 *      outputs outside the recent-turn shield to a head + tail preview (keeping extra
 *      tail lines when `isError` is true, and preserving any `long_responses/` path).
 *   3. Stale tool images — drops bulky base64 images from old tool results outside
 *      the recent-turn shield.
 * - Prompt Cache Preservation (Epoch-Batched Freezing):
 *   Never rewrites the prompt prefix on every turn. Instead, holds a frozen prefix
 *   slice `[0 .. frozenBoundary)` byte-identical across turns until newly aged
 *   reclaimable bloat exceeds `minReclaimTokens`, then advances the boundary in one
 *   clean batch.
 */

import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ExtensionAPI, InlineExtension } from '@earendil-works/pi-coding-agent';
import { estimateTokensDensityAware } from '../../shared/src/utils/large-response.ts';

export const SHIORI_CONTEXT_OPTIMIZER_EXTENSION_NAME = 'shiori-context-optimizer';

export interface ContextOptimizerOptions {
  /** Number of most recent user turns to keep 100% untouched. Default: 4. */
  keepRecentTurns?: number;
  /** Minimum reclaimable token savings required before advancing the frozen boundary. */
  minReclaimTokens?: number;
  /** Optional provider context window getter for dynamic reclaim thresholds. */
  getContextWindow?: () => number | undefined;
  /** Minimum estimated tokens for a generic aged tool result to be head+tail folded. Default: 600. */
  toolFoldThresholdTokens?: number;
  /** Minimum char length for a superseded file read to be folded. Default: 500. */
  supersededReadMinChars?: number;
  /** Head lines kept when folding a normal aged tool output. Default: 10. */
  foldHeadLines?: number;
  /** Tail lines kept when folding a normal aged tool output. Default: 10. */
  foldTailLines?: number;
  /** Tail lines kept when folding an error tool output (preserves stack traces). Default: 24. */
  foldErrorTailLines?: number;
  /** Optional debug logger. */
  log?: (message: string) => void;
}

export interface ContextOptimizerStats {
  /** Number of batch boundary advances performed in this session. */
  compactionBatches: number;
  /** Current frozen message boundary index. */
  frozenBoundary: number;
  /** Cumulative tokens saved in the currently active projection. */
  activeSavedTokens: number;
  /** Number of volatile user blocks stripped in the active projection. */
  strippedVolatileMessages: number;
  /** Number of superseded reads folded in the active projection. */
  foldedSupersededReads: number;
  /** Number of aged large tool outputs folded in the active projection. */
  foldedAgedOutputs: number;
  /** Number of old tool images omitted in the active projection. */
  omittedOldImages: number;
}

export interface ContextOptimizerState {
  frozenBoundary: number;
  frozenOutputs: AgentMessage[];
  lastMessageCount: number;
  firstMessageSignature: string;
  stats: ContextOptimizerStats;
}

export interface ContextOptimizer {
  readonly extension: InlineExtension;
  getStats(): ContextOptimizerStats;
  reset(): void;
}

const DEFAULT_KEEP_RECENT_TURNS = 4;
const DEFAULT_MIN_RECLAIM_TOKENS = 8_000;
const MIN_DYNAMIC_RECLAIM_TOKENS = 3_000;
const MAX_DYNAMIC_RECLAIM_TOKENS = 12_000;
const DYNAMIC_RECLAIM_WINDOW_FRACTION = 0.06;
const DEFAULT_TOOL_FOLD_THRESHOLD_TOKENS = 600;
const DEFAULT_SUPERSEDED_READ_MIN_CHARS = 500;
const DEFAULT_FOLD_HEAD_LINES = 10;
const DEFAULT_FOLD_TAIL_LINES = 10;
const DEFAULT_FOLD_ERROR_TAIL_LINES = 24;
const ESTIMATED_IMAGE_TOKENS = 1_200;

/** Tools that read a file path (case-insensitive matching). */
const READ_TOOL_NAMES = new Set(['read', 'read_file', 'safe_read']);
/** Tools that mutate a file path and therefore supersede earlier reads. */
const MUTATE_TOOL_NAMES = new Set(['edit', 'write', 'write_file', 'edit_file', 'notebook_edit']);

/**
 * Stale per-turn volatile blocks injected by PromptBuilder on user messages.
 * Stripped only from older messages inside the aged region; never from the latest turn.
 */
const VOLATILE_BLOCK_PATTERNS: readonly RegExp[] = [
  /^\*\*USER'S DATE AND TIME:[^\n]*\*\*\s*(?:-\s*Use this as the current[^\n]*)?\n*/gm,
  /<session_state>[\s\S]*?<\/session_state>\s*/g,
  /<sources>[\s\S]*?<\/sources>\s*/g,
  /<developer_context\b[^>]*\bscope="volatile"[^>]*>[\s\S]*?<\/developer_context>\s*/g,
  /<creative_lens\b[^>]*>[\s\S]*?<\/creative_lens>\s*/g,
];

interface ToolCallMeta {
  id: string;
  name: string;
  normalizedName: string;
  filePath?: string;
  messageIndex: number;
}

interface FileTouch {
  op: 'read' | 'edit' | 'write';
  messageIndex: number;
}

type TextBlock = { type: 'text'; text: string };
type ImageBlock = { type: 'image'; data?: string; mimeType?: string };
type ToolCallBlock = { type: 'toolCall'; id?: string; name?: string; arguments?: Record<string, unknown> };
type GenericBlock = { type: string; [key: string]: unknown };

// ============================================================
// Helpers
// ============================================================

export function createInitialOptimizerState(): ContextOptimizerState {
  return {
    frozenBoundary: 0,
    frozenOutputs: [],
    lastMessageCount: 0,
    firstMessageSignature: '',
    stats: {
      compactionBatches: 0,
      frozenBoundary: 0,
      activeSavedTokens: 0,
      strippedVolatileMessages: 0,
      foldedSupersededReads: 0,
      foldedAgedOutputs: 0,
      omittedOldImages: 0,
    },
  };
}

export function normalizeFilePath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
}

function extractPathFromToolArgs(args: Record<string, unknown> | undefined): string | undefined {
  if (!args || typeof args !== 'object') return undefined;
  const candidate = args.path ?? args.file_path ?? args.filePath ?? args.target_file;
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
}

/**
 * Strip PromptBuilder's stale volatile blocks from an older user message string.
 * Returns null if nothing changed or if stripping would empty the message.
 */
export function stripStaleVolatileBlocks(text: string): { text: string; savedTokens: number } | null {
  let updated = text;
  for (const pattern of VOLATILE_BLOCK_PATTERNS) {
    updated = updated.replace(pattern, '');
  }
  updated = updated.replace(/\n{3,}/g, '\n\n').trim();
  if (updated === text.trim() || updated.length === 0) {
    return null;
  }
  const beforeTokens = estimateTokensDensityAware(text);
  const afterTokens = estimateTokensDensityAware(updated);
  const savedTokens = Math.max(0, beforeTokens - afterTokens);
  if (savedTokens < 20) return null;
  return { text: updated, savedTokens };
}

/**
 * Fold a large aged tool output into a head + tail skeleton while preserving
 * archive file pointers (e.g. `long_responses/...`) and error stack tails.
 */
export function foldLargeToolText(
  text: string,
  toolName: string,
  options: {
    isError?: boolean;
    headLines?: number;
    tailLines?: number;
    errorTailLines?: number;
    thresholdTokens?: number;
  } = {},
): { text: string; savedTokens: number } | null {
  const threshold = options.thresholdTokens ?? DEFAULT_TOOL_FOLD_THRESHOLD_TOKENS;
  const beforeTokens = estimateTokensDensityAware(text);
  if (beforeTokens < threshold) return null;

  const headCount = options.headLines ?? DEFAULT_FOLD_HEAD_LINES;
  const tailCount = options.isError
    ? (options.errorTailLines ?? DEFAULT_FOLD_ERROR_TAIL_LINES)
    : (options.tailLines ?? DEFAULT_FOLD_TAIL_LINES);

  const lines = text.split('\n');
  let folded: string;

  if (lines.length <= headCount + tailCount + 2) {
    // Few lines but very long lines (e.g. minified JSON/JS): slice by characters
    const headChars = 800;
    const tailChars = options.isError ? 1_400 : 600;
    if (text.length <= headChars + tailChars + 200) return null;
    const omittedChars = text.length - headChars - tailChars;
    folded =
      `${text.slice(0, headChars)}\n` +
      `... [Context trimmed: ~${omittedChars} chars (~${Math.max(1, beforeTokens - estimateTokensDensityAware(text.slice(0, headChars) + text.slice(-tailChars)))} tokens) omitted from earlier "${toolName}" output] ...\n` +
      `${text.slice(-tailChars)}`;
  } else {
    const head = lines.slice(0, headCount);
    const tail = lines.slice(-tailCount);
    const middle = lines.slice(headCount, lines.length - tailCount);

    // Preserve any saved archive path pointer that may sit in the middle
    const preservedRefs = middle
      .filter((line) => /Full data saved to:|long_responses[/\\]/i.test(line))
      .slice(0, 2);

    const omittedLines = middle.length;
    const approxMiddleTokens = estimateTokensDensityAware(middle.join('\n'));
    const marker = [
      `... [Context trimmed: ${omittedLines} lines (~${approxMiddleTokens} tokens) omitted from earlier "${toolName}" output] ...`,
      ...preservedRefs,
    ].join('\n');

    folded = [...head, marker, ...tail].join('\n');
  }

  const afterTokens = estimateTokensDensityAware(folded);
  const savedTokens = beforeTokens - afterTokens;
  if (savedTokens < 100) return null;

  return { text: folded, savedTokens };
}

function computeMessageSignature(msg: AgentMessage | undefined): string {
  if (!msg) return '';
  const m = msg as Record<string, unknown>;
  const role = typeof m.role === 'string' ? m.role : '';
  const ts = typeof m.timestamp === 'number' ? String(m.timestamp) : '';
  let snippet = '';
  if (typeof m.content === 'string') {
    snippet = m.content.slice(0, 64);
  } else if (Array.isArray(m.content) && m.content.length > 0) {
    const first = m.content[0] as Record<string, unknown> | undefined;
    if (first && typeof first.text === 'string') snippet = first.text.slice(0, 64);
  } else if (typeof m.summary === 'string') {
    snippet = m.summary.slice(0, 64);
  }
  return `${role}:${ts}:${snippet}`;
}

/**
 * Compute the message index separating aged history `[0 .. cutoff)` from the
 * protected recent-turn shield `[cutoff .. messages.length)`.
 */
export function computeSafeCutoffIndex(messages: readonly AgentMessage[], keepRecentTurns: number): number {
  if (keepRecentTurns <= 0) return messages.length;
  const userIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if ((messages[i] as Record<string, unknown>)?.role === 'user') {
      userIndices.push(i);
    }
  }
  if (userIndices.length <= keepRecentTurns) return 0;
  return userIndices[userIndices.length - keepRecentTurns]!;
}

function indexToolCallsAndFileTouches(messages: readonly AgentMessage[]): {
  toolCallsById: Map<string, ToolCallMeta>;
  latestFileTouch: Map<string, FileTouch>;
} {
  const toolCallsById = new Map<string, ToolCallMeta>();
  const latestFileTouch = new Map<string, FileTouch>();

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i] as Record<string, unknown>;
    if (msg?.role !== 'assistant' || !Array.isArray(msg.content)) continue;

    for (const block of msg.content as GenericBlock[]) {
      if (block?.type !== 'toolCall') continue;
      const tc = block as ToolCallBlock;
      if (typeof tc.id !== 'string' || typeof tc.name !== 'string') continue;

      const normalizedName = tc.name.toLowerCase();
      const rawPath = extractPathFromToolArgs(tc.arguments);
      const normPath = normalizeFilePath(rawPath);

      toolCallsById.set(tc.id, {
        id: tc.id,
        name: tc.name,
        normalizedName,
        filePath: rawPath,
        messageIndex: i,
      });

      if (normPath) {
        if (READ_TOOL_NAMES.has(normalizedName)) {
          latestFileTouch.set(normPath, { op: 'read', messageIndex: i });
        } else if (MUTATE_TOOL_NAMES.has(normalizedName)) {
          const op: 'edit' | 'write' = normalizedName.includes('write') ? 'write' : 'edit';
          latestFileTouch.set(normPath, { op, messageIndex: i });
        }
      }
    }
  }

  return { toolCallsById, latestFileTouch };
}

interface RegionPassResult {
  messages: AgentMessage[];
  savedTokens: number;
  strippedVolatileMessages: number;
  foldedSupersededReads: number;
  foldedAgedOutputs: number;
  omittedOldImages: number;
}

function transformRange(
  allMessages: readonly AgentMessage[],
  startIndex: number,
  endIndex: number,
  toolCallsById: Map<string, ToolCallMeta>,
  latestFileTouch: Map<string, FileTouch>,
  options: Required<
    Pick<
      ContextOptimizerOptions,
      | 'toolFoldThresholdTokens'
      | 'supersededReadMinChars'
      | 'foldHeadLines'
      | 'foldTailLines'
      | 'foldErrorTailLines'
    >
  >,
): RegionPassResult {
  const out: AgentMessage[] = [];
  let savedTokens = 0;
  let strippedVolatileMessages = 0;
  let foldedSupersededReads = 0;
  let foldedAgedOutputs = 0;
  let omittedOldImages = 0;

  const latestUserIndex = (() => {
    for (let i = allMessages.length - 1; i >= 0; i--) {
      if ((allMessages[i] as Record<string, unknown>)?.role === 'user') return i;
    }
    return -1;
  })();

  for (let i = startIndex; i < endIndex; i++) {
    const original = allMessages[i]!;
    const msg = original as Record<string, unknown>;

    // 1) Older user message: strip stale volatile envelopes
    if (msg.role === 'user' && i !== latestUserIndex) {
      if (typeof msg.content === 'string') {
        const stripped = stripStaleVolatileBlocks(msg.content);
        if (stripped) {
          savedTokens += stripped.savedTokens;
          strippedVolatileMessages++;
          out.push({ ...msg, content: stripped.text } as unknown as AgentMessage);
          continue;
        }
      } else if (Array.isArray(msg.content)) {
        let changed = false;
        let msgSaved = 0;
        const newContent = (msg.content as GenericBlock[]).map((block) => {
          if (block?.type === 'text' && typeof block.text === 'string') {
            const stripped = stripStaleVolatileBlocks(block.text);
            if (stripped) {
              changed = true;
              msgSaved += stripped.savedTokens;
              return { ...block, text: stripped.text };
            }
          }
          return block;
        });
        if (changed) {
          savedTokens += msgSaved;
          strippedVolatileMessages++;
          out.push({ ...msg, content: newContent } as unknown as AgentMessage);
          continue;
        }
      }
      out.push(original);
      continue;
    }

    // 2) Older toolResult: superseded read folding, aged head+tail folding, old image stripping
    if (msg.role === 'toolResult' && Array.isArray(msg.content)) {
      const toolCallId = typeof msg.toolCallId === 'string' ? msg.toolCallId : '';
      const toolName = typeof msg.toolName === 'string' ? msg.toolName : 'tool';
      const isError = Boolean(msg.isError);
      const callMeta = toolCallsById.get(toolCallId);
      const normPath = normalizeFilePath(callMeta?.filePath);
      const latestTouch = normPath ? latestFileTouch.get(normPath) : undefined;

      const isSupersededRead = Boolean(
        !isError &&
        callMeta &&
        READ_TOOL_NAMES.has(callMeta.normalizedName) &&
        normPath &&
        latestTouch &&
        latestTouch.messageIndex > callMeta.messageIndex,
      );

      let changed = false;
      const newBlocks: GenericBlock[] = [];

      for (const block of msg.content as GenericBlock[]) {
        if (block?.type === 'image') {
          changed = true;
          savedTokens += ESTIMATED_IMAGE_TOKENS;
          omittedOldImages++;
          newBlocks.push({
            type: 'text',
            text: `[Context trimmed: earlier image from "${toolName}" omitted to save context]`,
          } satisfies TextBlock);
          continue;
        }

        if (block?.type === 'text' && typeof block.text === 'string') {
          if (isSupersededRead && block.text.length >= options.supersededReadMinChars) {
            const beforeTokens = estimateTokensDensityAware(block.text);
            const replacement =
              `[Context trimmed: earlier read of "${callMeta!.filePath}" (~${beforeTokens} tokens) ` +
              `was superseded by a later ${latestTouch!.op}. Re-read the file if exact lines are needed.]`;
            const afterTokens = estimateTokensDensityAware(replacement);
            if (beforeTokens - afterTokens > 50) {
              changed = true;
              savedTokens += beforeTokens - afterTokens;
              foldedSupersededReads++;
              newBlocks.push({ ...block, text: replacement });
              continue;
            }
          }

          const folded = foldLargeToolText(block.text, toolName, {
            isError,
            headLines: options.foldHeadLines,
            tailLines: options.foldTailLines,
            errorTailLines: options.foldErrorTailLines,
            thresholdTokens: options.toolFoldThresholdTokens,
          });
          if (folded) {
            changed = true;
            savedTokens += folded.savedTokens;
            foldedAgedOutputs++;
            newBlocks.push({ ...block, text: folded.text });
            continue;
          }
        }

        newBlocks.push(block);
      }

      if (changed) {
        out.push({ ...msg, content: newBlocks } as unknown as AgentMessage);
        continue;
      }
    }

    out.push(original);
  }

  return {
    messages: out,
    savedTokens,
    strippedVolatileMessages,
    foldedSupersededReads,
    foldedAgedOutputs,
    omittedOldImages,
  };
}

function resolveMinReclaimTokens(options: ContextOptimizerOptions): number {
  if (typeof options.minReclaimTokens === 'number' && options.minReclaimTokens >= 0) {
    return options.minReclaimTokens;
  }
  const cw = options.getContextWindow?.();
  if (typeof cw === 'number' && cw > 0) {
    return Math.max(
      MIN_DYNAMIC_RECLAIM_TOKENS,
      Math.min(MAX_DYNAMIC_RECLAIM_TOKENS, Math.floor(cw * DYNAMIC_RECLAIM_WINDOW_FRACTION)),
    );
  }
  return DEFAULT_MIN_RECLAIM_TOKENS;
}

// ============================================================
// Core Projection Engine (Pure + Stateful)
// ============================================================

/**
 * Project a message list through L0 + L1 optimization using epoch-batched
 * prefix freezing so prompt cache stays intact across ordinary turns.
 *
 * Returns `undefined` when no optimization is active yet (zero overhead).
 */
export function optimizeContextMessages(
  messages: readonly AgentMessage[],
  state: ContextOptimizerState,
  options: ContextOptimizerOptions = {},
): AgentMessage[] | undefined {
  if (messages.length === 0) {
    state.frozenBoundary = 0;
    state.frozenOutputs = [];
    state.lastMessageCount = 0;
    state.firstMessageSignature = '';
    return undefined;
  }

  const firstSig = computeMessageSignature(messages[0]);
  // Reset frozen state when history shrank (compaction / branch switch / session reset)
  // or when the head entry changed.
  if (
    messages.length < state.lastMessageCount ||
    (state.firstMessageSignature && firstSig !== state.firstMessageSignature) ||
    state.frozenBoundary > messages.length
  ) {
    state.frozenBoundary = 0;
    state.frozenOutputs = [];
    state.stats.frozenBoundary = 0;
    state.stats.activeSavedTokens = 0;
    state.stats.strippedVolatileMessages = 0;
    state.stats.foldedSupersededReads = 0;
    state.stats.foldedAgedOutputs = 0;
    state.stats.omittedOldImages = 0;
  }

  state.lastMessageCount = messages.length;
  state.firstMessageSignature = firstSig;

  const keepRecentTurns = options.keepRecentTurns ?? DEFAULT_KEEP_RECENT_TURNS;
  const safeCutoff = computeSafeCutoffIndex(messages, keepRecentTurns);
  const resolvedTransformOpts = {
    toolFoldThresholdTokens: options.toolFoldThresholdTokens ?? DEFAULT_TOOL_FOLD_THRESHOLD_TOKENS,
    supersededReadMinChars: options.supersededReadMinChars ?? DEFAULT_SUPERSEDED_READ_MIN_CHARS,
    foldHeadLines: options.foldHeadLines ?? DEFAULT_FOLD_HEAD_LINES,
    foldTailLines: options.foldTailLines ?? DEFAULT_FOLD_TAIL_LINES,
    foldErrorTailLines: options.foldErrorTailLines ?? DEFAULT_FOLD_ERROR_TAIL_LINES,
  };

  if (safeCutoff > state.frozenBoundary) {
    const { toolCallsById, latestFileTouch } = indexToolCallsAndFileTouches(messages);
    // Measure how much *new* bloat has accumulated between frozenBoundary and safeCutoff
    const deltaPreview = transformRange(
      messages,
      state.frozenBoundary,
      safeCutoff,
      toolCallsById,
      latestFileTouch,
      resolvedTransformOpts,
    );

    const minReclaim = resolveMinReclaimTokens(options);
    if (deltaPreview.savedTokens >= minReclaim) {
      // Advance boundary in one clean batch: re-optimize [0 .. safeCutoff) so
      // newly superseded reads inside the old prefix are folded too.
      const fullPrefix = transformRange(
        messages,
        0,
        safeCutoff,
        toolCallsById,
        latestFileTouch,
        resolvedTransformOpts,
      );

      state.frozenBoundary = safeCutoff;
      state.frozenOutputs = fullPrefix.messages;
      state.stats.compactionBatches += 1;
      state.stats.frozenBoundary = safeCutoff;
      state.stats.activeSavedTokens = fullPrefix.savedTokens;
      state.stats.strippedVolatileMessages = fullPrefix.strippedVolatileMessages;
      state.stats.foldedSupersededReads = fullPrefix.foldedSupersededReads;
      state.stats.foldedAgedOutputs = fullPrefix.foldedAgedOutputs;
      state.stats.omittedOldImages = fullPrefix.omittedOldImages;

      options.log?.(
        `[context-optimizer] Batch #${state.stats.compactionBatches}: frozen 0..${safeCutoff}/${messages.length} msgs, ` +
        `saved ~${fullPrefix.savedTokens} tokens (volatile=${fullPrefix.strippedVolatileMessages}, ` +
        `supersededReads=${fullPrefix.foldedSupersededReads}, agedOutputs=${fullPrefix.foldedAgedOutputs}, ` +
        `images=${fullPrefix.omittedOldImages})`,
      );
    }
  }

  if (state.frozenBoundary === 0) {
    return undefined;
  }

  return [...state.frozenOutputs, ...messages.slice(state.frozenBoundary)];
}

/**
 * Unconditionally prune a slice of messages that are about to be summarized by
 * L2 compaction. Shrinks summarization prompt size by 60–80% while preserving
 * file paths, commands, error stack traces, and user text.
 */
export function pruneMessagesForSummarization(
  messages: readonly AgentMessage[],
  options: Pick<
    ContextOptimizerOptions,
    'toolFoldThresholdTokens' | 'supersededReadMinChars' | 'foldHeadLines' | 'foldTailLines' | 'foldErrorTailLines'
  > = {},
): { messages: AgentMessage[]; savedTokens: number } {
  if (messages.length === 0) return { messages: [], savedTokens: 0 };
  const { toolCallsById, latestFileTouch } = indexToolCallsAndFileTouches(messages);
  const res = transformRange(messages, 0, messages.length, toolCallsById, latestFileTouch, {
    toolFoldThresholdTokens: options.toolFoldThresholdTokens ?? 350,
    supersededReadMinChars: options.supersededReadMinChars ?? 300,
    foldHeadLines: options.foldHeadLines ?? 8,
    foldTailLines: options.foldTailLines ?? 8,
    foldErrorTailLines: options.foldErrorTailLines ?? 20,
  });
  return { messages: res.messages, savedTokens: res.savedTokens };
}

// ============================================================
// Pi Inline Extension Factory
// ============================================================

export function createContextOptimizer(options: ContextOptimizerOptions = {}): ContextOptimizer {
  const state = createInitialOptimizerState();

  const factory = (pi: ExtensionAPI): void => {
    pi.on('context', (event) => {
      const optimized = optimizeContextMessages(event.messages, state, options);
      return optimized ? { messages: optimized } : undefined;
    });
  };

  return {
    extension: {
      name: SHIORI_CONTEXT_OPTIMIZER_EXTENSION_NAME,
      factory,
      hidden: true,
    },
    getStats: () => ({ ...state.stats }),
    reset: () => {
      const fresh = createInitialOptimizerState();
      state.frozenBoundary = fresh.frozenBoundary;
      state.frozenOutputs = fresh.frozenOutputs;
      state.lastMessageCount = fresh.lastMessageCount;
      state.firstMessageSignature = fresh.firstMessageSignature;
      state.stats = fresh.stats;
    },
  };
}
