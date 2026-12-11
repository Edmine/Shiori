import { afterEach, describe, expect, it } from 'bun:test'
import type { LlmConnection } from '../storage.ts'
import {
  clearClaudeBedrockRoutingEnvVars,
  getMiniModel,
  resolveAuthEnvVars,
  resetManagedAnthropicAuthEnvVars,
} from '../llm-connections.ts'

const ENV_KEYS = [
  'CLAUDE_CODE_USE_BEDROCK',
  'AWS_BEARER_TOKEN_BEDROCK',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'AWS_REGION',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
] as const

const originalEnv = new Map<string, string | undefined>(
  ENV_KEYS.map((key) => [key, process.env[key]]),
)

function restoreEnv(): void {
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key)
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

afterEach(() => {
  restoreEnv()
})

function createBedrockConnection(
  overrides: Partial<LlmConnection> = {},
): LlmConnection {
  return {
    slug: 'bedrock-test',
    name: 'Bedrock Test',
    providerType: 'bedrock',
    authType: 'bearer_token',
    awsRegion: 'us-east-1',
    createdAt: Date.now(),
    ...overrides,
  } as LlmConnection
}

describe('Bedrock auth env handling', () => {
  it('resolveAuthEnvVars does not enable Claude Bedrock routing for bedrock connections', async () => {
    // Per packages/shared/CLAUDE.md: "Pi Bedrock uses its own AWS env path
    // instead." resolveAuthEnvVars is Anthropic-SDK-only and short-circuits
    // for non-Anthropic providers (including bedrock); the Pi backend wires
    // AWS credentials in its own postInit() path. The contract this test
    // protects is that none of the Claude-specific Bedrock routing env vars
    // — which would mis-route the Claude SDK subprocess at AWS — leak out.
    const connection = createBedrockConnection()
    const credentialManager = {
      getLlmApiKey: async () => 'bedrock-bearer-token',
      getLlmIamCredentials: async () => null,
    }

    const result = await resolveAuthEnvVars(
      connection,
      connection.slug,
      credentialManager as any,
      async () => ({}),
    )

    expect(result.success).toBe(true)
    expect(result.envVars.CLAUDE_CODE_USE_BEDROCK).toBeUndefined()
    expect(result.envVars.AWS_BEARER_TOKEN_BEDROCK).toBeUndefined()
    expect(result.envVars.ANTHROPIC_BEDROCK_BASE_URL).toBeUndefined()
  })

  it('clearClaudeBedrockRoutingEnvVars removes only Claude-specific Bedrock routing vars', () => {
    const env: Record<string, string | undefined> = {
      CLAUDE_CODE_USE_BEDROCK: '1',
      AWS_BEARER_TOKEN_BEDROCK: 'token',
      ANTHROPIC_BEDROCK_BASE_URL: 'https://bedrock.example.com',
      AWS_REGION: 'us-east-1',
    }

    clearClaudeBedrockRoutingEnvVars(env)

    expect(env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined()
    expect(env.AWS_BEARER_TOKEN_BEDROCK).toBeUndefined()
    expect(env.ANTHROPIC_BEDROCK_BASE_URL).toBeUndefined()
    expect(env.AWS_REGION).toBe('us-east-1')
  })

  it('resetManagedAnthropicAuthEnvVars clears Bedrock routing vars from process env', () => {
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'
    process.env.AWS_BEARER_TOKEN_BEDROCK = 'token'
    process.env.ANTHROPIC_BEDROCK_BASE_URL = 'https://bedrock.example.com'
    process.env.AWS_REGION = 'us-east-1'

    resetManagedAnthropicAuthEnvVars()

    expect(process.env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined()
    expect(process.env.AWS_BEARER_TOKEN_BEDROCK).toBeUndefined()
    expect(process.env.ANTHROPIC_BEDROCK_BASE_URL).toBeUndefined()

    const originalRegion = originalEnv.get('AWS_REGION')
    if (originalRegion === undefined) {
      expect(process.env.AWS_REGION).toBeUndefined()
    } else {
      expect(process.env.AWS_REGION).toBe(originalRegion)
    }
  })
})

describe('Claude Code custom relay auth env handling', () => {
  it('maps anthropic bearer_token to ANTHROPIC_AUTH_TOKEN with ANTHROPIC_BASE_URL', async () => {
    const connection: LlmConnection = {
      slug: 'cc-relay-bearer',
      name: 'CC Relay',
      providerType: 'anthropic',
      authType: 'bearer_token',
      baseUrl: 'https://cc-relay.example.com',
      createdAt: Date.now(),
    }
    const credentialManager = {
      getLlmApiKey: async () => 'sk-relay-bearer-123',
    }

    const result = await resolveAuthEnvVars(
      connection,
      connection.slug,
      credentialManager as any,
      async () => ({}),
    )

    expect(result.success).toBe(true)
    expect(result.envVars).toEqual({
      ANTHROPIC_BASE_URL: 'https://cc-relay.example.com',
      ANTHROPIC_AUTH_TOKEN: 'sk-relay-bearer-123',
    })
    expect(result.envVars.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('maps anthropic api_key_with_endpoint to ANTHROPIC_API_KEY with ANTHROPIC_BASE_URL', async () => {
    const connection: LlmConnection = {
      slug: 'cc-relay-apikey',
      name: 'CC Relay',
      providerType: 'anthropic',
      authType: 'api_key_with_endpoint',
      baseUrl: 'https://cc-relay.example.com',
      createdAt: Date.now(),
    }
    const credentialManager = {
      getLlmApiKey: async () => 'sk-relay-key-456',
    }

    const result = await resolveAuthEnvVars(
      connection,
      connection.slug,
      credentialManager as any,
      async () => ({}),
    )

    expect(result.success).toBe(true)
    expect(result.envVars).toEqual({
      ANTHROPIC_BASE_URL: 'https://cc-relay.example.com',
      ANTHROPIC_API_KEY: 'sk-relay-key-456',
    })
    expect(result.envVars.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
  })

  it('resetManagedAnthropicAuthEnvVars clears ANTHROPIC_AUTH_TOKEN', () => {
    process.env.ANTHROPIC_AUTH_TOKEN = 'temporary-token'
    resetManagedAnthropicAuthEnvVars()
    expect(process.env.ANTHROPIC_AUTH_TOKEN as string | undefined).toBe(originalEnv.get('ANTHROPIC_AUTH_TOKEN'))
  })

  it('injects CC-Switch style claudeModelMapping env vars for all slots', async () => {
    const connection: LlmConnection = {
      slug: 'cc-relay-mapped',
      name: 'CC Relay Mapped',
      providerType: 'anthropic',
      authType: 'bearer_token',
      baseUrl: 'https://cc-relay.example.com',
      claudeModelMapping: {
        main: 'claude-sonnet-4-6',
        opus: 'claude-opus-4-6',
        sonnet: 'claude-sonnet-4-6',
        haiku: 'claude-haiku-4-5-20251001',
      },
      createdAt: Date.now(),
    }
    const credentialManager = {
      getLlmApiKey: async () => 'sk-mapped',
    }

    const result = await resolveAuthEnvVars(
      connection,
      connection.slug,
      credentialManager as any,
      async () => ({}),
    )

    expect(result.success).toBe(true)
    expect(result.envVars).toEqual({
      ANTHROPIC_BASE_URL: 'https://cc-relay.example.com',
      ANTHROPIC_AUTH_TOKEN: 'sk-mapped',
      ANTHROPIC_MODEL: 'claude-sonnet-4-6',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-6',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-6',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5-20251001',
      ANTHROPIC_SMALL_FAST_MODEL: 'claude-haiku-4-5-20251001',
    })
    expect(getMiniModel(connection)).toBe('claude-haiku-4-5-20251001')
  })

  it('falls back empty Opus/Sonnet/Haiku mapping slots to main model', async () => {
    const connection: LlmConnection = {
      slug: 'cc-relay-single',
      name: 'CC Relay Single',
      providerType: 'anthropic',
      authType: 'bearer_token',
      baseUrl: 'https://cc-relay.example.com',
      claudeModelMapping: {
        main: 'glm-4.7',
      },
      createdAt: Date.now(),
    }
    const credentialManager = {
      getLlmApiKey: async () => 'sk-single',
    }

    const result = await resolveAuthEnvVars(
      connection,
      connection.slug,
      credentialManager as any,
      async () => ({}),
    )

    expect(result.success).toBe(true)
    expect(result.envVars).toEqual({
      ANTHROPIC_BASE_URL: 'https://cc-relay.example.com',
      ANTHROPIC_AUTH_TOKEN: 'sk-single',
      ANTHROPIC_MODEL: 'glm-4.7',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-4.7',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-4.7',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-4.7',
      ANTHROPIC_SMALL_FAST_MODEL: 'glm-4.7',
    })
  })

  it('resetManagedAnthropicAuthEnvVars clears Claude model mapping env vars', () => {
    process.env.ANTHROPIC_MODEL = 'glm-4.7'
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'glm-4.7'
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'glm-4.7'
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'glm-4.7'
    process.env.ANTHROPIC_SMALL_FAST_MODEL = 'glm-4.7'

    resetManagedAnthropicAuthEnvVars()

    expect(process.env.ANTHROPIC_MODEL as string | undefined).toBe(originalEnv.get('ANTHROPIC_MODEL'))
    expect(process.env.ANTHROPIC_DEFAULT_OPUS_MODEL as string | undefined).toBe(originalEnv.get('ANTHROPIC_DEFAULT_OPUS_MODEL'))
    expect(process.env.ANTHROPIC_DEFAULT_SONNET_MODEL as string | undefined).toBe(originalEnv.get('ANTHROPIC_DEFAULT_SONNET_MODEL'))
    expect(process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL as string | undefined).toBe(originalEnv.get('ANTHROPIC_DEFAULT_HAIKU_MODEL'))
    expect(process.env.ANTHROPIC_SMALL_FAST_MODEL as string | undefined).toBe(originalEnv.get('ANTHROPIC_SMALL_FAST_MODEL'))
  })
})
