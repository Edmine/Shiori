import { existsSync } from 'node:fs'
import { appendFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  RPC_CHANNELS,
  type MemorySnapshot,
  type ProjectMemoryTarget,
  type UserMemoryProfile,
} from '@craft-agent/shared/protocol'
import { getWorkspaceByNameOrId, loadPreferences, updatePreferences } from '@craft-agent/shared/config'
import {
  appendProjectMemoryEntry,
  getProjectMemoryPath,
  loadWorkspaceProjects,
  MEMORY_FILENAME,
} from '@craft-agent/shared/projects'
import type { RpcServer } from '@craft-agent/server-core/transport'

export const HANDLED_CHANNELS = [
  RPC_CHANNELS.memory.GET,
  RPC_CHANNELS.memory.SAVE_PROJECT,
  RPC_CHANNELS.memory.APPEND_PROJECT,
  RPC_CHANNELS.memory.SAVE_USER,
] as const

async function isSafeMemoryPath(workspaceRootPath: string, targetPath: string): Promise<boolean> {
  const realRoot = await realpath(resolve(workspaceRootPath)).catch(() => null)
  if (!realRoot) return false

  const absTarget = resolve(targetPath)
  if (basename(absTarget) !== MEMORY_FILENAME) return false

  const lexicalRel = relative(realRoot, absTarget)
  if (!lexicalRel || lexicalRel.startsWith('..') || isAbsolute(lexicalRel)) return false

  // Walk up to the nearest existing ancestor and verify its realpath stays inside realRoot
  let ancestor = dirname(absTarget)
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor)
    if (parent === ancestor) return false
    ancestor = parent
  }
  const realAncestor = await realpath(ancestor).catch(() => null)
  if (!realAncestor) return false
  const realRel = relative(realRoot, realAncestor)
  if (realRel.startsWith('..') || isAbsolute(realRel)) return false

  return true
}

export function registerMemoryHandlers(server: RpcServer): void {
  server.handle(
    RPC_CHANNELS.memory.GET,
    async (_ctx, workspaceId: string, projectId?: string | null): Promise<MemorySnapshot> => {
      const prefs = loadPreferences()
      const user: UserMemoryProfile = {
        notes: prefs.notes ?? '',
        tasteAesthetics: prefs.taste?.aesthetics ?? '',
        tasteReferences: prefs.taste?.references ?? '',
        tasteAvoid: prefs.taste?.avoid ?? '',
      }

      const workspace = getWorkspaceByNameOrId(workspaceId)
      const targets: ProjectMemoryTarget[] = []
      let activeTargetId = '__workspace__'

      if (workspace) {
        const wsMemoryPath = join(workspace.rootPath, MEMORY_FILENAME)
        const wsExists = existsSync(wsMemoryPath)
        const wsContent = wsExists ? await readFile(wsMemoryPath, 'utf8').catch(() => '') : ''
        targets.push({
          id: '__workspace__',
          slug: null,
          name: `${workspace.name || 'Workspace'} (全局项目记忆)`,
          memoryPath: wsMemoryPath,
          content: wsContent,
          exists: wsExists,
        })

        const projects = loadWorkspaceProjects(workspace.rootPath)
        for (const proj of projects) {
          const projectSlug = proj.config.slug
          const memoryPath = getProjectMemoryPath(workspace.rootPath, projectSlug)
          const exists = existsSync(memoryPath)
          const content = exists ? await readFile(memoryPath, 'utf8').catch(() => '') : ''
          const id = proj.config.id
          targets.push({
            id,
            slug: projectSlug,
            name: proj.config.name || projectSlug,
            memoryPath,
            content,
            exists,
          })
          if (projectId && (id === projectId || projectSlug === projectId)) {
            activeTargetId = id
          }
        }
      }

      return { user, targets, activeTargetId }
    },
  )

  server.handle(
    RPC_CHANNELS.memory.SAVE_PROJECT,
    async (_ctx, workspaceId: string, memoryPath: string, content: string): Promise<{ ok: boolean; error?: string }> => {
      const workspace = getWorkspaceByNameOrId(workspaceId)
      if (!workspace) return { ok: false, error: 'Workspace not found.' }
      if (!(await isSafeMemoryPath(workspace.rootPath, memoryPath))) {
        return { ok: false, error: 'Invalid MEMORY.md path outside workspace.' }
      }
      await mkdir(dirname(memoryPath), { recursive: true })
      await writeFile(memoryPath, content, 'utf8')
      return { ok: true }
    },
  )

  server.handle(
    RPC_CHANNELS.memory.APPEND_PROJECT,
    async (
      _ctx,
      workspaceId: string,
      projectSlug: string | null,
      heading: string,
      note: string,
    ): Promise<{ ok: boolean; error?: string }> => {
      const workspace = getWorkspaceByNameOrId(workspaceId)
      if (!workspace) return { ok: false, error: 'Workspace not found.' }
      const trimmedNote = note.trim()
      if (!trimmedNote) return { ok: false, error: 'Memory note cannot be empty.' }
      const cleanHeading = (heading || '').trim() || new Date().toISOString().slice(0, 16).replace('T', ' ')

      if (projectSlug) {
        appendProjectMemoryEntry(workspace.rootPath, projectSlug, cleanHeading, trimmedNote)
        return { ok: true }
      }

      const wsMemoryPath = join(workspace.rootPath, MEMORY_FILENAME)
      const existing = existsSync(wsMemoryPath) ? await readFile(wsMemoryPath, 'utf8').catch(() => '') : ''
      const sep = existing === '' ? '' : existing.endsWith('\n') ? '\n' : '\n\n'
      await appendFile(wsMemoryPath, `${sep}## ${cleanHeading}\n\n${trimmedNote}\n`, 'utf8')
      return { ok: true }
    },
  )

  server.handle(
    RPC_CHANNELS.memory.SAVE_USER,
    async (_ctx, profile: UserMemoryProfile): Promise<{ ok: boolean }> => {
      const existing = loadPreferences()
      updatePreferences({
        notes: profile.notes.trim() || undefined,
        taste: {
          ...existing.taste,
          aesthetics: profile.tasteAesthetics.trim() || undefined,
          references: profile.tasteReferences.trim() || undefined,
          avoid: profile.tasteAvoid.trim() || undefined,
        },
      })
      return { ok: true }
    },
  )
}
