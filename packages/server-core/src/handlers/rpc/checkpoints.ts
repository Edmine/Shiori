import { RPC_CHANNELS, type RewindMode } from '@craft-agent/shared/protocol'
import type { RpcServer } from '@craft-agent/server-core/transport'
import type { HandlerDeps } from '../handler-deps'

export const HANDLED_CHANNELS = [
  RPC_CHANNELS.checkpoints.LIST,
  RPC_CHANNELS.checkpoints.CREATE_MANUAL,
  RPC_CHANNELS.checkpoints.PREVIEW_REWIND,
  RPC_CHANNELS.checkpoints.REWIND,
] as const

export function registerCheckpointsHandlers(server: RpcServer, deps: HandlerDeps): void {
  server.handle(RPC_CHANNELS.checkpoints.LIST, async (_ctx, sessionId: string) => {
    return deps.sessionManager.listCheckpoints(sessionId)
  })

  server.handle(RPC_CHANNELS.checkpoints.CREATE_MANUAL, async (_ctx, sessionId: string, label?: string) => {
    return deps.sessionManager.createManualCheckpoint(sessionId, label)
  })

  server.handle(RPC_CHANNELS.checkpoints.PREVIEW_REWIND, async (_ctx, sessionId: string, checkpointId: string) => {
    return deps.sessionManager.previewRewind(sessionId, checkpointId)
  })

  server.handle(
    RPC_CHANNELS.checkpoints.REWIND,
    async (_ctx, sessionId: string, checkpointId: string, mode: RewindMode) => {
      return deps.sessionManager.rewindToCheckpoint(sessionId, checkpointId, mode)
    },
  )
}
