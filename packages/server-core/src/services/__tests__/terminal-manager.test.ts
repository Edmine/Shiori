import { describe, expect, it, afterEach } from 'bun:test'
import { tmpdir } from 'node:os'
import { TerminalManager } from '../terminal-manager'

const managers: TerminalManager[] = []

afterEach(() => {
  while (managers.length > 0) {
    managers.pop()!.disposeAll()
  }
})

describe('TerminalManager', () => {
  it('spawns a persistent shell, executes commands with UTF-8 output, and cleans up', async () => {
    let collected = ''
    const manager = new TerminalManager({
      onOutput: (_clientId, chunk) => {
        collected += chunk.data
      },
      onExit: () => {},
    })
    managers.push(manager)

    const info = manager.create('client-1', { cwd: tmpdir() })
    expect(info.id).toMatch(/^term-/)
    expect(info.isRunning).toBe(true)
    expect(manager.listForClient('client-1')).toHaveLength(1)

    const marker = 'SHIORI_TERM_OK_中文_42'
    const writeRes = manager.write(info.id, `echo ${marker}\n`)
    expect(writeRes.ok).toBe(true)

    // Wait up to 4 seconds for shell startup + echo output
    const deadline = Date.now() + 4000
    while (!collected.includes(marker) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 60))
    }

    expect(collected).toContain(marker)
    expect(manager.getBuffer(info.id, 'client-1')).toContain(marker)

    // Cross-client isolation checks
    expect(manager.write(info.id, 'echo hack\n', 'client-2').ok).toBe(false)
    expect(manager.interrupt(info.id, 'client-2').ok).toBe(false)
    expect(manager.getBuffer(info.id, 'client-2')).toBe('')
    expect(manager.kill(info.id, 'client-2').ok).toBe(false)
    expect(manager.listForClient('client-1')).toHaveLength(1)

    manager.cleanupClient('client-1')
    expect(manager.listForClient('client-1')).toHaveLength(0)
  })
})
