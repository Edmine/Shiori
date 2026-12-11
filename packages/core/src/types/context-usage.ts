/** Live telemetry from Shiori's L0/L1/L2 smart context engine (optional, Pi sessions). */
export interface ContextOptimizationSummary {
  /** Estimated tokens currently saved in the active context projection (L0 + L1). */
  savedTokens: number;
  /** Number of superseded reads, aged tool outputs, volatile blocks, or old images trimmed. */
  foldedItems: number;
  /** True when a background L2 shadow compaction summary is pre-warmed for instant hit. */
  shadowReady: boolean;
  /** Cumulative L2 fast/shadow compactions completed in this session. */
  fastCompactions?: number;
}

/** Current model-context occupancy, separate from cumulative/billable token usage. */
export interface ContextUsageSnapshot {
  /** null means the context changed and no fresh count is available yet. */
  usedTokens: number | null;
  /** Resolved backend window, not necessarily the model's advertised capacity. */
  limitTokens?: number;
  limitKind: 'compaction' | 'context';
  isEstimate: boolean;
  isStale: boolean;
  canCompact: boolean;
  /** Optional L0/L1/L2 optimization summary surfaced in the ContextUsageChip tooltip. */
  optimization?: ContextOptimizationSummary;
}
