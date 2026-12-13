import { RPC_CHANNELS, type TerminalShellKind } from '@craft-agent/shared/protocol'
import { pushTyped, type RpcServer } from '@craft-agent/server-core/transport'
import { TerminalManager } from '../../services/terminal-manager'

export const HANDLED_CHANNELS = [
  RPC_CHANNELS.terminal.CREATE,
  RPC_CHANNELS.terminal.WRITE,
  RPC_CHANNELS.terminal.INTERRUPT,
  RPC_CHANNELS.terminal.KILL,
  RPC_CHANNELS.terminal.LIST,
  RPC_CHANNELS.terminal.GET_BUFFER,
] as const

let activeTerminalManager: TerminalManager | null = null

export function cleanupTerminalsForClient(clientId: string): void {
  activeTerminalManager?.cleanupClient(clientId)
}

export function registerTerminalHandlers(server: RpcServer): void {
  const manager = new TerminalManager({
    onOutput: (clientId, chunk) => {
      pushTyped(server, RPC_CHANNELS.terminal.OUTPUT, { to: 'client', clientId }, chunk)
    },
    onExit: (clientId, payload) => {
      pushTyped(server, RPC_CHANNELS.terminal.EXIT, { to: 'client', clientId }, payload)
    },
  })
  activeTerminalManager = manager

  server.handle(
    RPC_CHANNELS.terminal.CREATE,
    async (ctx, options?: { cwd?: string; shell?: TerminalShellKind; title?: string }) => {
      return manager.create(ctx.clientId, options)
    },
  )

  server.handle(RPC_CHANNELS.terminal.WRITE, async (ctx, terminalId: string, data: string) => {
    return manager.write(terminalId, data, ctx.clientId)
  })

  server.handle(RPC_CHANNELS.terminal.INTERRUPT, async (ctx, terminalId: string) => {
    return manager.interrupt(terminalId, ctx.clientId)
  })

  server.handle(RPC_CHANNELS.terminal.KILL, async (ctx, terminalId: string) => {
    return manager.kill(terminalId, ctx.clientId)
  })

  server.handle(RPC_CHANNELS.terminal.LIST, async (ctx) => {
    return manager.listForClient(ctx.clientId)
  })

  server.handle(RPC_CHANNELS.terminal.GET_BUFFER, async (ctx, terminalId: string) => {
    return manager.getBuffer(terminalId, ctx.clientId)
  })
}
