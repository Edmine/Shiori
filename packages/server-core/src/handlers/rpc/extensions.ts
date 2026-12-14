import { RPC_CHANNELS } from '@craft-agent/shared/protocol'
import type { RpcServer } from '@craft-agent/server-core/transport'
import type { HandlerDeps } from '../handler-deps'

export const HANDLED_CHANNELS = [
  RPC_CHANNELS.extensions.GET_STATUS,
  RPC_CHANNELS.extensions.RELOAD,
] as const

export function registerExtensionsHandlers(server: RpcServer, deps: HandlerDeps): void {
  server.handle(RPC_CHANNELS.extensions.GET_STATUS, async () => {
    return deps.sessionManager.getUserExtensionsStatus()
  })

  server.handle(RPC_CHANNELS.extensions.RELOAD, async () => {
    return deps.sessionManager.reloadUserExtensions()
  })
}
