/**
 * Shiori Smart Compaction (L2) for Pi Agent sessions.
 *
 * Replaces Pi SDK's slow single-shot main-model blocking compaction (often 60-120s
 * on reasoning/flagship models) with a fast, structured, anti-amnesia pipeline:
 *
 * 1. L1 Pre-Pruning + Thinking Stripping:
 *    Before summarizing, strips stale volatile blocks, collapses superseded reads,
 *    folds bulky tool results, omits verbose `thinking` chains, and truncates huge
 *    tool-call payloads (e.g. `write.content`), shrinking summarization input by 70-85%.
 * 2. 6-Slot Anti-Amnesia Structured Summary:
 *    Produces a deterministic Markdown digest preserving Immutable Constraints,
 *    Decisions & Rejected Paths, Active Files & Code State, Progress, Observed Errors,
 *    and Next Steps — plus `<read-files>` / `<modified-files>` tags compatible with Pi SDK.
 * 3. Fast Mini-Model Execution with Safe Fallback:
 *    Runs via `runMiniCompletion` (fast/cheap model, typically 3-8s). On any abort,
 *    error, or low-quality empty output, returns `undefined` so Pi SDK seamlessly
 *    falls back to its native compaction.
 * 4. Background Shadow Pre-Warming:
 *    When context utilization crosses `prewarmRatio` (default 60%) at `agent_end`,
 *    computes a shadow summary in the background. When `session_before_compact`
 *    fires later, an exact cache hit resolves in < 5ms; a slightly newer cut point
 *    performs an ultra-fast incremental merge on only the trailing delta.
 */

import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  findCutPoint,
  type CompactionResult,
  type ExtensionAPI,
  type FileOperations,
  type InlineExtension,
  type SessionBeforeCompactEvent,
  type SessionEntry,
} from '@earendil-works/pi-coding-agent';
import { estimateTokensDensityAware } from '../../shared/src/utils/large-response.ts';
import { pruneMessagesForSummarization } from './context-optimizer.ts';

export const SHIORI_SMART_COMPACTION_EXTENSION_NAME = 'shiori-smart-compaction';

export interface SmartCompactionFileLists {
  readFiles: string[];
  modifiedFiles: string[];
}

export interface SmartCompactionStats {
  /** Number of compactions handled by Shiori Smart Compaction. */
  handledCompactions: number;
  /** Number of compactions served instantly from background shadow cache. */
  shadowCacheHits: number;
  /** Number of compactions accelerated via incremental delta merge on top of shadow cache. */
  shadowIncrementalHits: number;
  /** Number of compactions that fell back to Pi SDK native compaction. */
  nativeFallbacks: number;
  /** Number of background shadow pre-warms completed. */
  shadowPrewarmsCompleted: number;
}

export interface SmartCompactionSessionAccess {
  getBranch(): SessionEntry[];
  getContextUsage(): { tokens: number | null; contextWindow: number } | undefined;
  getCompactionSettings(): { enabled: boolean; reserveTokens: number; keepRecentTokens: number };
}

export interface SmartCompactionOptions {
  /** Fast completion runner (typically `runMiniCompletion` backed by a mini/flash model). */
  runFastSummary: (prompt: string) => Promise<string | null>;
  /** Optional session accessor for background shadow pre-warming at `agent_end`. */
  getSessionAccess?: () => SmartCompactionSessionAccess | undefined;
  /** Context usage ratio (against effective compaction limit) to trigger background pre-warm. Default: 0.60. */
  prewarmRatio?: number;
  /** Maximum characters of serialized transcript fed into the fast summary model. Default: 64_000. */
  maxTranscriptChars?: number;
  /** Minimum valid summary length in chars before falling back to native compaction. Default: 80. */
  minSummaryChars?: number;
  /** Optional debug logger. */
  log?: (message: string) => void;
}

export interface SmartCompaction {
  readonly extension: InlineExtension;
  getStats(): SmartCompactionStats;
  /** True when a non-expired background shadow summary is cached and ready for instant hit. */
  isShadowReady(): boolean;
  clearShadowCache(): void;
}

interface ShadowCacheEntry {
  firstKeptEntryId: string;
  summarizedCount: number;
  previousSummary: string;
  /** Raw structured summary body (without appended `<read-files>` / `<modified-files>` tags). */
  summaryBody: string;
  createdAt: number;
}

const DEFAULT_PREWARM_RATIO = 0.60;
const DEFAULT_MAX_TRANSCRIPT_CHARS = 64_000;
const DEFAULT_MIN_SUMMARY_CHARS = 80;
const TOOL_ARG_MAX_VALUE_CHARS = 160;
const TOOL_RESULT_SERIALIZE_MAX_CHARS = 1_600;
const SHADOW_CACHE_MAX_AGE_MS = 15 * 60 * 1_000;

// ============================================================
// File Lists & Formatting (matches Pi SDK conventions)
// ============================================================

export function computeSmartFileLists(fileOps: FileOperations): SmartCompactionFileLists {
  const modified = new Set([...fileOps.edited, ...fileOps.written]);
  const readFiles = [...fileOps.read].filter((f) => !modified.has(f)).sort();
  const modifiedFiles = [...modified].sort();
  return { readFiles, modifiedFiles };
}

export function formatSmartFileOperations(readFiles: string[], modifiedFiles: string[]): string {
  const sections: string[] = [];
  if (readFiles.length > 0) {
    sections.push(`<read-files>\n${readFiles.join('\n')}\n</read-files>`);
  }
  if (modifiedFiles.length > 0) {
    sections.push(`<modified-files>\n${modifiedFiles.join('\n')}\n</modified-files>`);
  }
  return sections.length > 0 ? `\n\n${sections.join('\n\n')}` : '';
}

function collectFileOpsFromMessages(messages: readonly AgentMessage[]): FileOperations {
  const fileOps: FileOperations = { read: new Set(), written: new Set(), edited: new Set() };
  for (const raw of messages) {
    const msg = raw as Record<string, unknown>;
    if (msg?.role !== 'assistant' || !Array.isArray(msg.content)) continue;
    for (const block of msg.content as Array<Record<string, unknown>>) {
      if (block?.type !== 'toolCall' || typeof block.name !== 'string') continue;
      const args = block.arguments as Record<string, unknown> | undefined;
      const path = typeof args?.path === 'string' ? args.path : undefined;
      if (!path) continue;
      const name = block.name.toLowerCase();
      if (name === 'read' || name === 'safe_read') fileOps.read.add(path);
      else if (name === 'write') fileOps.written.add(path);
      else if (name === 'edit') fileOps.edited.add(path);
    }
  }
  return fileOps;
}

// ============================================================
// High-SNR Conversation Serialization (L1 Pruned, No Thinking Bloat)
// ============================================================

function extractPlainText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content as Array<Record<string, unknown>>) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim());
    }
  }
  return parts.join('\n');
}

function formatCompactToolArgs(args: Record<string, unknown> | undefined): string {
  if (!args || typeof args !== 'object') return '';
  const entries: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    // Skip internal UI metadata fields to keep summary input clean
    if (k === '_displayName' || k === '_intent') continue;
    if (typeof v === 'string') {
      const compact = v.length > TOOL_ARG_MAX_VALUE_CHARS
        ? `${v.slice(0, TOOL_ARG_MAX_VALUE_CHARS)}…(${v.length} chars)`
        : v;
      entries.push(`${k}=${JSON.stringify(compact)}`);
    } else {
      const serialized = JSON.stringify(v);
      if (serialized === undefined) continue;
      const compact = serialized.length > TOOL_ARG_MAX_VALUE_CHARS
        ? `${serialized.slice(0, TOOL_ARG_MAX_VALUE_CHARS)}…`
        : serialized;
      entries.push(`${k}=${compact}`);
    }
  }
  return entries.join(', ');
}

function truncateToolResultForSummary(text: string, isError: boolean): string {
  if (text.length <= TOOL_RESULT_SERIALIZE_MAX_CHARS) return text;
  if (isError) {
    // Preserve tail for error messages / stack traces
    const headLen = 400;
    const tailLen = TOOL_RESULT_SERIALIZE_MAX_CHARS - headLen;
    return `${text.slice(0, headLen)}\n... [${text.length - TOOL_RESULT_SERIALIZE_MAX_CHARS} chars omitted] ...\n${text.slice(-tailLen)}`;
  }
  const headLen = 900;
  const tailLen = TOOL_RESULT_SERIALIZE_MAX_CHARS - headLen;
  return `${text.slice(0, headLen)}\n... [${text.length - TOOL_RESULT_SERIALIZE_MAX_CHARS} chars omitted] ...\n${text.slice(-tailLen)}`;
}

/**
 * Serialize messages into a compact, high-signal transcript for fast summarization:
 * - Applies L0/L1 pruning first (removes volatile headers & superseded reads)
 * - Drops verbose `thinking` blocks (biggest bloat in SDK native serializer)
 * - Truncates oversized tool arguments (e.g. full `write` file bodies)
 * - Keeps error tails intact
 * - Enforces a hard character budget with head+tail preservation when extreme
 */
export function serializeForSmartCompaction(
  messages: readonly AgentMessage[],
  maxChars: number = DEFAULT_MAX_TRANSCRIPT_CHARS,
): { transcript: string; prunedTokens: number } {
  const { messages: pruned, savedTokens } = pruneMessagesForSummarization(messages);
  const parts: string[] = [];

  for (const raw of pruned) {
    const msg = raw as Record<string, unknown>;
    const role = msg?.role;

    if (role === 'user') {
      const text = extractPlainText(msg.content);
      if (text) parts.push(`[User]: ${text}`);
    } else if (role === 'assistant' && Array.isArray(msg.content)) {
      const textParts: string[] = [];
      const toolCalls: string[] = [];

      for (const block of msg.content as Array<Record<string, unknown>>) {
        // Deliberately skip `thinking` blocks — they bloat summarization by 3-5x
        // without adding facts that aren't already reflected in actions/replies.
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          textParts.push(block.text.trim());
        } else if (block?.type === 'toolCall' && typeof block.name === 'string') {
          const argStr = formatCompactToolArgs(block.arguments as Record<string, unknown> | undefined);
          toolCalls.push(`${block.name}(${argStr})`);
        }
      }

      if (textParts.length > 0) parts.push(`[Assistant]: ${textParts.join('\n')}`);
      if (toolCalls.length > 0) parts.push(`[Tool Calls]: ${toolCalls.join('; ')}`);
    } else if (role === 'toolResult') {
      const text = extractPlainText(msg.content);
      if (text) {
        const toolName = typeof msg.toolName === 'string' ? msg.toolName : 'tool';
        const isError = Boolean(msg.isError);
        const tag = isError ? `[Tool Error (${toolName})]` : `[Tool Result (${toolName})]`;
        parts.push(`${tag}: ${truncateToolResultForSummary(text, isError)}`);
      }
    } else if (role === 'compactionSummary' && typeof msg.summary === 'string' && msg.summary.trim()) {
      parts.push(`[Prior Compaction Summary]:\n${msg.summary.trim()}`);
    } else if (role === 'branchSummary' && typeof msg.summary === 'string' && msg.summary.trim()) {
      parts.push(`[Branch Summary]:\n${msg.summary.trim()}`);
    }
  }

  let transcript = parts.join('\n\n');
  if (transcript.length > maxChars) {
    // Keep opening context (initial goal/constraints) + latest tail (recent state)
    const headBudget = Math.floor(maxChars * 0.25);
    const tailBudget = maxChars - headBudget - 120;
    const omitted = transcript.length - headBudget - tailBudget;
    transcript =
      `${transcript.slice(0, headBudget)}\n\n` +
      `[... ${omitted} middle transcript characters omitted to stay within fast-summary budget ...]\n\n` +
      `${transcript.slice(-tailBudget)}`;
  }

  return { transcript, prunedTokens: savedTokens };
}

// ============================================================
// 6-Slot Anti-Amnesia Prompt Builder
// ============================================================

export function buildSmartCompactionPrompt(params: {
  transcript: string;
  previousSummary?: string;
  turnPrefixTranscript?: string;
  customInstructions?: string;
  fileLists: SmartCompactionFileLists;
}): string {
  const { transcript, previousSummary, turnPrefixTranscript, customInstructions, fileLists } = params;

  const isUpdate = Boolean(previousSummary && previousSummary.trim().length > 0);
  const sections: string[] = [
    'You are a precision context-compaction engine for an AI studio/engineering agent.',
    'Do NOT continue the conversation or answer user questions. Output ONLY the structured Markdown checkpoint below so the next turn can continue seamlessly without amnesia.',
    '',
    'Required exact Markdown structure:',
    '## Immutable Constraints & User Goal',
    '- Core goal(s) and every explicit requirement, preference, language, or hard constraint the user stated. NEVER drop or dilute hard constraints.',
    '',
    '## Key Decisions & Rejected Approaches',
    '- Confirmed architectural, creative, or product decisions with brief rationale.',
    '- Approaches explicitly rejected by the user or proven invalid (so the agent does NOT retry them).',
    '',
    '## Active Files & Code State',
    '- Exact file paths, key symbols/APIs, and what was changed or verified.',
    '',
    '## Progress & Completed Work',
    '- Concrete checklist of finished items (`[x]`) and in-progress items (`[ ]`).',
    '',
    '## Observed Errors & Root Causes',
    '- Relevant error messages, failing tests, or gotchas discovered and whether they are resolved.',
    '',
    '## Next Steps & Open Questions',
    '- Immediate next concrete action(s) and any unresolved blockers or pending user inputs.',
    '',
    'Rules:',
    '- Be concrete, dense, and factual. Preserve exact file paths, identifiers, commands, and numbers.',
    '- Match the primary language of the user conversation (e.g., Simplified Chinese if the user writes in Chinese, English otherwise) while keeping the English Markdown headings above.',
    '- Do NOT include `<read-files>` or `<modified-files>` tags (they are appended automatically).',
  ];

  if (customInstructions && customInstructions.trim()) {
    sections.push('', 'Additional user compaction instructions (must follow):', customInstructions.trim());
  }

  if (fileLists.modifiedFiles.length > 0 || fileLists.readFiles.length > 0) {
    sections.push(
      '',
      'Tracked file inventory from tool calls:',
      ...(fileLists.modifiedFiles.length > 0 ? [`- Modified: ${fileLists.modifiedFiles.join(', ')}`] : []),
      ...(fileLists.readFiles.length > 0 ? [`- Read-only: ${fileLists.readFiles.slice(0, 30).join(', ')}`] : []),
    );
  }

  if (isUpdate) {
    sections.push(
      '',
      '<previous-summary>',
      previousSummary!.trim(),
      '</previous-summary>',
      '',
      'Update and merge the previous summary with the new conversation segment below. Preserve all still-relevant constraints, decisions, and file references; update progress and next steps.',
    );
  }

  sections.push('', '<conversation>', transcript, '</conversation>');

  if (turnPrefixTranscript && turnPrefixTranscript.trim()) {
    sections.push(
      '',
      '<split-turn-prefix>',
      turnPrefixTranscript.trim(),
      '</split-turn-prefix>',
      '',
      'Also briefly incorporate the split-turn prefix context into Progress / Next Steps so the remaining suffix of that turn makes complete sense.',
    );
  }

  return sections.join('\n');
}

/**
 * Strip any accidental `<read-files>` / `<modified-files>` tags the model might
 * have echoed before we append canonical file tags.
 */
function sanitizeSummaryBody(raw: string): string {
  return raw
    .replace(/<read-files>[\s\S]*?<\/read-files>/gi, '')
    .replace(/<modified-files>[\s\S]*?<\/modified-files>/gi, '')
    .trim();
}

// ============================================================
// Background Pre-Warming Helper
// ============================================================

function extractMessagesFromEntries(entries: readonly SessionEntry[]): AgentMessage[] {
  const msgs: AgentMessage[] = [];
  for (const entry of entries) {
    const e = entry as unknown as Record<string, unknown>;
    if (e.type === 'message' && e.message && typeof e.message === 'object') {
      msgs.push(e.message as AgentMessage);
    } else if (e.type === 'custom_message') {
      msgs.push({
        role: 'custom',
        customType: e.customType,
        content: e.content,
        display: e.display,
        details: e.details,
        timestamp: typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : Date.now(),
      } as unknown as AgentMessage);
    } else if (e.type === 'branch_summary' && typeof e.summary === 'string') {
      msgs.push({
        role: 'branchSummary',
        summary: e.summary,
        fromId: e.fromId,
        timestamp: typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : Date.now(),
      } as unknown as AgentMessage);
    }
  }
  return msgs;
}

function previewCompactionSlice(
  branchEntries: readonly SessionEntry[],
  keepRecentTokens: number,
): {
  firstKeptEntryId: string;
  messagesToSummarize: AgentMessage[];
  previousSummary: string;
  fileOps: FileOperations;
} | null {
  if (branchEntries.length < 6) return null;

  // Find latest compaction entry (if any) as boundary start
  let prevCompactionIndex = -1;
  let previousSummary = '';
  for (let i = branchEntries.length - 1; i >= 0; i--) {
    const entry = branchEntries[i] as unknown as Record<string, unknown>;
    if (entry.type === 'compaction') {
      prevCompactionIndex = i;
      previousSummary = typeof entry.summary === 'string' ? entry.summary : '';
      break;
    }
  }

  const boundaryStart = prevCompactionIndex + 1;
  const boundaryEnd = branchEntries.length;
  if (boundaryEnd - boundaryStart < 4) return null;

  const cut = findCutPoint(branchEntries as SessionEntry[], boundaryStart, boundaryEnd, keepRecentTokens);
  const firstKeptEntry = branchEntries[cut.firstKeptEntryIndex] as unknown as Record<string, unknown> | undefined;
  const firstKeptEntryId = typeof firstKeptEntry?.id === 'string' ? firstKeptEntry.id : '';
  if (!firstKeptEntryId) return null;

  const historyEnd = cut.isSplitTurn && cut.turnStartIndex >= boundaryStart
    ? cut.turnStartIndex
    : cut.firstKeptEntryIndex;
  const toSummarizeEntries = branchEntries.slice(boundaryStart, historyEnd);
  const messagesToSummarize = extractMessagesFromEntries(toSummarizeEntries);
  if (messagesToSummarize.length < 2) return null;

  const fileOps = collectFileOpsFromMessages(messagesToSummarize);
  return { firstKeptEntryId, messagesToSummarize, previousSummary, fileOps };
}

// ============================================================
// Pi Inline Extension Factory
// ============================================================

export function createSmartCompaction(options: SmartCompactionOptions): SmartCompaction {
  const prewarmRatio = options.prewarmRatio ?? DEFAULT_PREWARM_RATIO;
  const maxTranscriptChars = options.maxTranscriptChars ?? DEFAULT_MAX_TRANSCRIPT_CHARS;
  const minSummaryChars = options.minSummaryChars ?? DEFAULT_MIN_SUMMARY_CHARS;

  const stats: SmartCompactionStats = {
    handledCompactions: 0,
    shadowCacheHits: 0,
    shadowIncrementalHits: 0,
    nativeFallbacks: 0,
    shadowPrewarmsCompleted: 0,
  };

  let shadowCache: ShadowCacheEntry | null = null;
  let prewarmInFlight = false;
  let lastPrewarmKey = '';

  async function maybeStartShadowPrewarm(): Promise<void> {
    if (prewarmInFlight || !options.getSessionAccess) return;
    const access = options.getSessionAccess();
    if (!access) return;

    const settings = access.getCompactionSettings();
    if (!settings.enabled) return;

    const usage = access.getContextUsage();
    if (!usage || !usage.tokens || !usage.contextWindow || usage.contextWindow <= 0) return;

    const effectiveTrigger = Math.max(1, usage.contextWindow - settings.reserveTokens);
    const ratio = usage.tokens / effectiveTrigger;
    // Only pre-warm in the sweet spot [prewarmRatio, 0.98): early enough to finish
    // before compaction fires, not so early that we waste calls on tiny chats.
    if (ratio < prewarmRatio || ratio >= 0.98) return;

    const branch = access.getBranch();
    const preview = previewCompactionSlice(branch, settings.keepRecentTokens);
    if (!preview) return;

    const cacheKey = `${preview.firstKeptEntryId}:${preview.messagesToSummarize.length}`;
    if (cacheKey === lastPrewarmKey) return;

    prewarmInFlight = true;
    lastPrewarmKey = cacheKey;
    const startedAt = Date.now();

    try {
      const fileLists = computeSmartFileLists(preview.fileOps);
      const { transcript } = serializeForSmartCompaction(preview.messagesToSummarize, maxTranscriptChars);
      if (!transcript.trim()) return;

      const prompt = buildSmartCompactionPrompt({
        transcript,
        previousSummary: preview.previousSummary,
        fileLists,
      });

      const rawSummary = await options.runFastSummary(prompt);
      if (!rawSummary) return;

      const body = sanitizeSummaryBody(rawSummary);
      if (body.length < minSummaryChars) return;

      shadowCache = {
        firstKeptEntryId: preview.firstKeptEntryId,
        summarizedCount: preview.messagesToSummarize.length,
        previousSummary: preview.previousSummary,
        summaryBody: body,
        createdAt: Date.now(),
      };
      stats.shadowPrewarmsCompleted += 1;
      options.log?.(
        `[smart-compaction] Shadow pre-warm ready in ${Date.now() - startedAt}ms ` +
        `(ratio=${(ratio * 100).toFixed(0)}%, msgs=${preview.messagesToSummarize.length}, firstKept=${preview.firstKeptEntryId})`,
      );
    } catch (error) {
      options.log?.(
        `[smart-compaction] Shadow pre-warm ignored error: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      prewarmInFlight = false;
    }
  }

  async function handleBeforeCompact(
    event: SessionBeforeCompactEvent,
  ): Promise<{ compaction: CompactionResult } | undefined> {
    const startedAt = Date.now();
    const { preparation, customInstructions, signal, reason } = event;

    if (signal?.aborted) return undefined;
    if (!preparation?.firstKeptEntryId) return undefined;

    const hasCustomInstructions = Boolean(customInstructions && customInstructions.trim().length > 0);
    const fileLists = computeSmartFileLists(preparation.fileOps);
    const fileOpsSuffix = formatSmartFileOperations(fileLists.readFiles, fileLists.modifiedFiles);

    // 1. Instant exact hit from background shadow pre-warm (< 5ms!)
    const freshShadow =
      shadowCache && Date.now() - shadowCache.createdAt <= SHADOW_CACHE_MAX_AGE_MS
        ? shadowCache
        : null;

    if (
      freshShadow &&
      !hasCustomInstructions &&
      !preparation.isSplitTurn &&
      freshShadow.firstKeptEntryId === preparation.firstKeptEntryId &&
      freshShadow.summarizedCount === preparation.messagesToSummarize.length &&
      freshShadow.previousSummary === (preparation.previousSummary ?? '')
    ) {
      const fullSummary = `${freshShadow.summaryBody}${fileOpsSuffix}`;
      shadowCache = null;
      lastPrewarmKey = '';
      stats.handledCompactions += 1;
      stats.shadowCacheHits += 1;
      options.log?.(
        `[smart-compaction] Instant shadow cache hit (${reason}) in ${Date.now() - startedAt}ms ` +
        `(${preparation.tokensBefore} -> ~${estimateTokensDensityAware(fullSummary)} summary tokens)`,
      );
      return {
        compaction: {
          summary: fullSummary,
          firstKeptEntryId: preparation.firstKeptEntryId,
          tokensBefore: preparation.tokensBefore,
          details: fileLists,
        },
      };
    }

    // 2. Fast incremental hit: shadow cache covers the leading prefix of messagesToSummarize,
    // so only summarize the trailing delta messages on top of the cached summary.
    let baseSummary = preparation.previousSummary;
    let messagesForPrompt = preparation.messagesToSummarize;
    let usedIncrementalShadow = false;

    if (
      freshShadow &&
      !hasCustomInstructions &&
      freshShadow.previousSummary === (preparation.previousSummary ?? '') &&
      freshShadow.summarizedCount > 0 &&
      freshShadow.summarizedCount < preparation.messagesToSummarize.length
    ) {
      baseSummary = freshShadow.summaryBody;
      messagesForPrompt = preparation.messagesToSummarize.slice(freshShadow.summarizedCount);
      usedIncrementalShadow = true;
    }

    // 3. Serialize with L1 pre-pruning (drops thinking & superseded reads) and run fast model
    const { transcript, prunedTokens } = serializeForSmartCompaction(messagesForPrompt, maxTranscriptChars);
    const turnPrefixTranscript = preparation.isSplitTurn && preparation.turnPrefixMessages.length > 0
      ? serializeForSmartCompaction(preparation.turnPrefixMessages, Math.floor(maxTranscriptChars * 0.25)).transcript
      : undefined;

    if (!transcript.trim() && !turnPrefixTranscript?.trim()) {
      stats.nativeFallbacks += 1;
      return undefined;
    }

    const prompt = buildSmartCompactionPrompt({
      transcript,
      previousSummary: baseSummary,
      turnPrefixTranscript,
      customInstructions,
      fileLists,
    });

    try {
      const rawSummary = await options.runFastSummary(prompt);
      if (signal?.aborted) return undefined;

      if (!rawSummary) {
        stats.nativeFallbacks += 1;
        options.log?.('[smart-compaction] Fast summary returned null; falling back to native Pi compaction');
        return undefined;
      }

      const body = sanitizeSummaryBody(rawSummary);
      if (body.length < minSummaryChars) {
        stats.nativeFallbacks += 1;
        options.log?.(
          `[smart-compaction] Fast summary too short (${body.length} chars); falling back to native Pi compaction`,
        );
        return undefined;
      }

      const fullSummary = `${body}${fileOpsSuffix}`;
      shadowCache = null;
      lastPrewarmKey = '';
      stats.handledCompactions += 1;
      if (usedIncrementalShadow) stats.shadowIncrementalHits += 1;

      options.log?.(
        `[smart-compaction] Completed (${reason}, incremental=${usedIncrementalShadow}) in ${Date.now() - startedAt}ms ` +
        `(pre-pruned ~${prunedTokens} tok, ${preparation.tokensBefore} -> ~${estimateTokensDensityAware(fullSummary)} summary tok)`,
      );

      return {
        compaction: {
          summary: fullSummary,
          firstKeptEntryId: preparation.firstKeptEntryId,
          tokensBefore: preparation.tokensBefore,
          details: fileLists,
        },
      };
    } catch (error) {
      stats.nativeFallbacks += 1;
      options.log?.(
        `[smart-compaction] Fast summary threw (${error instanceof Error ? error.message : String(error)}); ` +
        'falling back to native Pi compaction',
      );
      return undefined;
    }
  }

  const factory = (pi: ExtensionAPI): void => {
    pi.on('session_before_compact', async (event) => handleBeforeCompact(event));
    pi.on('agent_end', () => {
      // Fire-and-forget background pre-warming; errors are caught internally.
      void maybeStartShadowPrewarm();
    });
    pi.on('session_shutdown', () => {
      shadowCache = null;
      lastPrewarmKey = '';
    });
  };

  return {
    extension: {
      name: SHIORI_SMART_COMPACTION_EXTENSION_NAME,
      factory,
      hidden: true,
    },
    getStats: () => ({ ...stats }),
    isShadowReady: () => Boolean(shadowCache && Date.now() - shadowCache.createdAt <= SHADOW_CACHE_MAX_AGE_MS),
    clearShadowCache: () => {
      shadowCache = null;
      lastPrewarmKey = '';
    },
  };
}
