/**
 * Protocol types for Shiori's Layered Memory Center (User Memory + Project MEMORY.md).
 */

export interface ProjectMemoryTarget {
  /** Project ID (or '__workspace__' for workspace-root MEMORY.md) */
  id: string
  /** Project slug (null for workspace root) */
  slug: string | null
  /** Human-friendly display name */
  name: string
  /** Absolute path to MEMORY.md */
  memoryPath: string
  /** Current Markdown content of MEMORY.md (empty string if file does not exist yet) */
  content: string
  /** Whether MEMORY.md exists on disk */
  exists: boolean
}

export interface UserMemoryProfile {
  notes: string
  tasteAesthetics: string
  tasteReferences: string
  tasteAvoid: string
}

export interface MemorySnapshot {
  user: UserMemoryProfile
  targets: ProjectMemoryTarget[]
  /** Preferred target ID for the active session (bound project or workspace root) */
  activeTargetId: string
}
