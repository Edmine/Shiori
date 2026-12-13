/**
 * Protocol types for Shiori's Checkpoint & Rewind system.
 *
 * Captures lightweight, non-invasive Git shadow tree snapshots before each user turn
 * (without touching the user's real .git/index, HEAD, branches, or git stash),
 * enabling file-level, chat-level, or combined timeline rewind with preview.
 */

export type RewindMode = 'code_and_chat' | 'code_only' | 'chat_only'

export interface SessionCheckpoint {
  /** Unique checkpoint ID (e.g. cp-<timestamp>-<rand>) */
  id: string
  /** Owning session ID */
  sessionId: string
  /** User message ID that initiated this turn (empty for manual/backup snapshots) */
  messageId?: string
  /** 1-based user turn number at snapshot time */
  turnIndex: number
  /** Short human-readable label (truncated user prompt or backup description) */
  label: string
  /** Original full user message text (for restoring into composer after chat rewind) */
  promptText?: string
  /** Creation timestamp in ms */
  createdAt: number
  /** Resolved Git repo root if directory was inside a git repository */
  repoRoot?: string
  /** Git tree SHA-1 produced by `git write-tree` using a temporary index */
  treeHash?: string
  /** Git HEAD commit SHA-1 when snapshot was captured */
  headCommit?: string
  /** Git branch name when snapshot was captured */
  branch?: string
  /** Number of session messages that existed strictly BEFORE this turn */
  messageCountBefore: number
  /** True for automatic safety snapshots created right before a code rewind */
  isBackup?: boolean
  /** True for user-created manual checkpoints */
  isManual?: boolean
}

export type CheckpointFileChangeKind = 'modified' | 'added' | 'deleted'

export interface CheckpointChangedFile {
  /** Repo-relative POSIX path */
  path: string
  /** What applying this rewind will do to the file in the working tree */
  action: CheckpointFileChangeKind
  /** Lines added by applying this rewind (target vs current) */
  additions: number
  /** Lines removed by applying this rewind (target vs current) */
  deletions: number
  /** True for binary files */
  isBinary?: boolean
}

export interface RewindPreviewResult {
  checkpoint: SessionCheckpoint
  /** Whether code rollback is available (checkpoint has a valid git treeHash & repoRoot) */
  canRewindCode: boolean
  /** Whether chat rollback is available (checkpoint points to an existing message in session) */
  canRewindChat: boolean
  /** Files that will be modified, restored, or removed when rewinding code */
  files: CheckpointChangedFile[]
  /** Total lines added across all affected files */
  totalAdditions: number
  /** Total lines removed across all affected files */
  totalDeletions: number
  /** Number of messages that will be removed if rewinding chat */
  messagesToRemove: number
  /** Non-fatal explanation if code or chat preview could not be computed */
  note?: string
}

export interface RewindResult {
  ok: boolean
  mode: RewindMode
  /** Number of files restored/deleted during code rewind */
  filesRestored: number
  /** Number of messages removed during chat rewind */
  messagesRemoved: number
  /** ID of the automatic safety backup checkpoint created before code rewind */
  backupCheckpointId?: string
  /** Original user prompt text (so UI can prefill composer for editing & resending) */
  restoredPromptText?: string
  /** Error message when ok === false */
  error?: string
}
