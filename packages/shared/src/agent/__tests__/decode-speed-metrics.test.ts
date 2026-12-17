import { describe, expect, it } from 'bun:test'
import { PiEventAdapter } from '../backend/pi/event-adapter.ts'

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

describe('PiEventAdapter per-API-call decode & prefill timing', () => {
  it('separates prefill wait, thinking+text decode, and local tool execution accurately', async () => {
    const adapter = new PiEventAdapter()
    adapter.startTurn()

    // Step 1: 80ms prefill -> thinking_delta -> 100ms decode -> message_end (output: 40)
    await sleep(80)
    for (const _ of adapter.adaptEvent({
      type: 'message_start',
      message: { role: 'assistant' },
    } as any)) {}
    for (const _ of adapter.adaptEvent({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', delta: 'thinking...' },
    } as any)) {}
    await sleep(100)
    for (const _ of adapter.adaptEvent({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'toolUse',
        content: [{ type: 'thinking', thinking: 'thinking...' }],
        usage: { input: 500, output: 40, cacheRead: 1000, cacheWrite: 0, totalTokens: 1540, cost: { total: 0 } },
      },
    } as any)) {}

    // Local tool execution: 150ms (must NOT be counted into decode or prefill!)
    await sleep(150)
    for (const _ of adapter.adaptEvent({
      type: 'tool_execution_end',
      toolCallId: 'tc-1',
      result: { content: [{ type: 'text', text: 'ok' }] },
      isError: false,
    } as any)) {}

    // Step 2: 60ms prefill -> text_delta -> 80ms decode -> message_end (output: 20)
    await sleep(60)
    for (const _ of adapter.adaptEvent({
      type: 'message_start',
      message: { role: 'assistant' },
    } as any)) {}
    for (const _ of adapter.adaptEvent({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'Done!' },
    } as any)) {}
    await sleep(80)
    for (const _ of adapter.adaptEvent({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'stop',
        content: [{ type: 'text', text: 'Done!' }],
        usage: { input: 100, output: 20, cacheRead: 1500, cacheWrite: 0, totalTokens: 1620, cost: { total: 0 } },
      },
    } as any)) {}

    const completeEvents = Array.from(adapter.adaptEvent({ type: 'agent_end' } as any))
    const complete = completeEvents.find((e) => e.type === 'complete') as any
    expect(complete?.usage).toBeDefined()
    expect(complete.usage.outputTokens).toBe(60)
    // TTFT should reflect Step 1 prefill (~80ms), NOT include Step 1 thinking or tool time
    expect(complete.usage.ttftMs).toBeGreaterThanOrEqual(60)
    expect(complete.usage.ttftMs).toBeLessThan(180)
    // Prefill should be Step 1 (~80ms) + Step 2 (~60ms) = ~140ms (excluding 150ms tool time)
    expect(complete.usage.prefillDurationMs).toBeGreaterThanOrEqual(110)
    expect(complete.usage.prefillDurationMs).toBeLessThan(260)
    // Pure decode should be Step 1 (~100ms) + Step 2 (~80ms) = ~180ms (excluding prefill & tool time)
    expect(complete.usage.decodeDurationMs).toBeGreaterThanOrEqual(150)
    expect(complete.usage.decodeDurationMs).toBeLessThan(300)
  })
})
