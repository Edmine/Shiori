import { RPC_CHANNELS } from '@craft-agent/shared/protocol'
import type { RpcServer } from '@craft-agent/server-core/transport'
import type { HandlerDeps } from '../handler-deps'

export const HANDLED_CHANNELS = [
  RPC_CHANNELS.extensions.GET_STATUS,
  RPC_CHANNELS.extensions.RELOAD,
  RPC_CHANNELS.extensions.INIT_DIR,
  RPC_CHANNELS.extensions.READ_FILE,
  RPC_CHANNELS.extensions.SAVE_FILE,
  RPC_CHANNELS.extensions.TOGGLE_FILE,
  RPC_CHANNELS.extensions.DELETE_FILE,
] as const

export function registerExtensionsHandlers(server: RpcServer, deps: HandlerDeps): void {
  server.handle(RPC_CHANNELS.extensions.GET_STATUS, async () => {
    return deps.sessionManager.getUserExtensionsStatus()
  })

  server.handle(RPC_CHANNELS.extensions.RELOAD, async () => {
    return deps.sessionManager.reloadUserExtensions()
  })

  server.handle(RPC_CHANNELS.extensions.INIT_DIR, async () => {
    return deps.sessionManager.initUserExtensionsDir()
  })

  server.handle(RPC_CHANNELS.extensions.READ_FILE, async (_ctx, fileName: string) => {
    return deps.sessionManager.readUserExtensionFile(fileName)
  })

  server.handle(RPC_CHANNELS.extensions.SAVE_FILE, async (_ctx, fileName: string, content: string) => {
    return deps.sessionManager.saveUserExtensionFile(fileName, content)
  })

  server.handle(RPC_CHANNELS.extensions.TOGGLE_FILE, async (_ctx, fileName: string, enabled: boolean) => {
    return deps.sessionManager.toggleUserExtensionFile(fileName, enabled)
  })

  server.handle(RPC_CHANNELS.extensions.DELETE_FILE, async (_ctx, fileName: string) => {
    return deps.sessionManager.deleteUserExtensionFile(fileName)
  })
}
