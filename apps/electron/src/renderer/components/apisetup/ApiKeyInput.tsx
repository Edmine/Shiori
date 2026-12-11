/**
 * ApiKeyInput - Reusable API key entry form control
 *
 * Renders a password input for the API key, a preset selector for Base URL,
 * and an optional Model override field.
 *
 * Does NOT include layout wrappers or action buttons — the parent
 * controls placement via the form ID ("api-key-form") for submit binding.
 *
 * Used in: Onboarding CredentialsStep, Settings API dialog
 */

import { useState, useEffect, useCallback, useRef } from "react"
import { useTranslation } from "react-i18next"
import { Command as CommandPrimitive } from "cmdk"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  StyledDropdownMenuContent,
  StyledDropdownMenuItem,
} from "@/components/ui/styled-dropdown"
import { cn } from "@/lib/utils"
import { Check, ChevronDown, Eye, EyeOff, Loader2, Plus, RefreshCw, Search, Star, X } from "lucide-react"
import { pickTierDefaults, resolveTierModels, type PiModelInfo } from "./tier-models"
import {
  deselectFilteredModels,
  mergeUniqueModels,
  resolveInitialFetchedSelection,
  selectFilteredModels,
  setDefaultCustomModel,
  toggleModelSelection,
} from "./custom-model-picker-helpers"
import {
  resolveCustomEndpointPayload,
  resolvePiAuthProviderForSubmit,
  resolvePresetStateForBaseUrlChange,
  type PresetKey,
} from "./submit-helpers"

import type { ClaudeModelMapping, CustomEndpointApi, CustomEndpointConfig } from '@config/llm-connections'
import { CLOUDFLARE_AI_GATEWAY_PROVIDER, CLOUDFLARE_AI_GATEWAY_URL_EXAMPLE, parseCloudflareGatewayUrl } from '@config/cloudflare-gateway'

export type ApiKeyStatus = 'idle' | 'validating' | 'success' | 'error'

export type { CustomEndpointApi }
export type CustomProtocolMode = CustomEndpointApi | 'claude-code'
export type ClaudeAuthHeader = 'api_key' | 'bearer_token'

export interface ApiKeySubmitData {
  apiKey: string
  baseUrl?: string
  connectionDefaultModel?: string
  models?: string[]
  piAuthProvider?: string
  modelSelectionMode?: 'automaticallySyncedFromProvider' | 'userDefined3Tier' | 'custom'
  /** Custom endpoint protocol — set when user configures an arbitrary API endpoint */
  customEndpoint?: CustomEndpointConfig
  /** Run custom baseUrl through the bundled Claude Code CLI kernel (supports CC-locked relays) */
  claudeCodeKernel?: boolean
  /** Auth header style for Claude Code custom endpoints */
  claudeAuthHeader?: ClaudeAuthHeader
  /** CC-Switch style model tier mapping for Claude Code custom endpoints */
  claudeModelMapping?: ClaudeModelMapping
  /** Skip connection test probe and save immediately */
  skipConnectionTest?: boolean
  /** IAM credentials for Pi+Bedrock (piAuthProvider='amazon-bedrock') setup */
  iamCredentials?: {
    accessKeyId: string
    secretAccessKey: string
    sessionToken?: string
  }
  /** AWS region for Pi+Bedrock */
  awsRegion?: string
  /** Bedrock authentication method — determines auth type for Pi+Bedrock connections */
  bedrockAuthMethod?: 'iam_credentials' | 'environment'
}

export interface ApiKeyInputProps {
  /** Current validation status */
  status: ApiKeyStatus
  /** Error message to display when status is 'error' */
  errorMessage?: string
  /** Called when the form is submitted with the key and optional endpoint config */
  onSubmit: (data: ApiKeySubmitData) => void
  /** Form ID for external submit button binding (default: "api-key-form") */
  formId?: string
  /** Disable the input (e.g. during validation) */
  disabled?: boolean
  /** Provider type determines which presets and placeholders to show */
  providerType?: 'anthropic' | 'openai' | 'pi' | 'google' | 'pi_api_key'
  /** Pre-fill values when editing an existing connection */
  initialValues?: {
    connectionSlug?: string
    apiKey?: string
    baseUrl?: string
    connectionDefaultModel?: string
    activePreset?: string
    models?: string[]
    /** Pre-fill the protocol toggle for custom endpoints */
    customApi?: CustomEndpointApi
    /** Pre-fill Claude Code kernel mode for custom Anthropic endpoints */
    claudeCodeKernel?: boolean
    /** Pre-fill auth header mode for Claude Code custom endpoints */
    claudeAuthHeader?: ClaudeAuthHeader
    /** Pre-fill model tier mapping for Claude Code custom endpoints */
    claudeModelMapping?: ClaudeModelMapping
  }
}

interface Preset {
  key: PresetKey
  label: string
  url: string
  placeholder?: string
  /** Requires the Pi SDK for authentication (e.g. OpenAI-compatible-only endpoint) — hidden in Anthropic API Key mode. */
  piOnly?: boolean
  /** Hint for the base URL field when the user must enter a tenant-specific endpoint. */
  urlPlaceholder?: string
}

// Anthropic provider presets - for Claude Code backend
// Also used by Pi API key flow (same providers, routed via Pi SDK)
const ANTHROPIC_PRESETS: Preset[] = [
  { key: 'anthropic', label: 'Anthropic', url: 'https://api.anthropic.com', placeholder: 'sk-ant-...' },
  { key: 'openai', label: 'OpenAI', url: 'https://api.openai.com/v1', placeholder: 'sk-...' },
  { key: 'openai-eu', label: 'OpenAI EU', url: 'https://eu.api.openai.com/v1', placeholder: 'sk-...' },
  { key: 'openai-us', label: 'OpenAI US', url: 'https://us.api.openai.com/v1', placeholder: 'sk-...' },
  { key: 'google', label: 'Google AI Studio', url: 'https://generativelanguage.googleapis.com/v1beta', placeholder: 'AIza...' },
  { key: 'openrouter', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', placeholder: 'sk-or-...' },
  { key: 'azure-openai-responses', label: 'Azure OpenAI', url: '', placeholder: 'Paste your key here...', urlPlaceholder: 'https://<resource>.openai.azure.com/openai/v1' },
  { key: 'amazon-bedrock', label: 'Amazon Bedrock', url: 'https://bedrock-runtime.us-east-1.amazonaws.com', placeholder: 'AKIA...' },
  { key: 'groq', label: 'Groq', url: 'https://api.groq.com/openai/v1', placeholder: 'gsk_...' },
  { key: 'mistral', label: 'Mistral', url: 'https://api.mistral.ai/v1', placeholder: 'Paste your key here...' },
  { key: 'deepseek', label: 'DeepSeek', url: 'https://api.deepseek.com', placeholder: 'sk-...' },
  { key: 'xai', label: 'xAI (Grok)', url: 'https://api.x.ai/v1', placeholder: 'xai-...' },
  { key: 'cerebras', label: 'Cerebras', url: 'https://api.cerebras.ai/v1', placeholder: 'csk-...' },
  { key: 'zai', label: 'z.ai (GLM)', url: 'https://api.z.ai/api/coding/paas/v4', placeholder: 'Paste your key here...' },
  { key: 'huggingface', label: 'Hugging Face', url: 'https://router.huggingface.co/v1', placeholder: 'hf_...' },
  { key: 'minimax-global', label: 'Minimax Global', url: 'https://api.minimax.io/anthropic', placeholder: 'Paste your key here...', piOnly: true },
  { key: 'minimax-cn', label: 'Minimax CN', url: 'https://api.minimaxi.com/anthropic', placeholder: 'Paste your key here...', piOnly: true },
  { key: 'kimi-coding', label: 'Kimi (Coding)', url: 'https://api.kimi.com/coding', placeholder: 'sk-kimi-...' },
  { key: 'moonshotai', label: 'Moonshot AI', url: 'https://api.moonshot.ai/v1', placeholder: 'sk-...', piOnly: true },
  { key: 'moonshotai-cn', label: 'Moonshot AI (CN)', url: 'https://api.moonshot.cn/v1', placeholder: 'sk-...', piOnly: true },
  { key: 'vercel-ai-gateway', label: 'Vercel AI Gateway', url: 'https://ai-gateway.vercel.sh', placeholder: 'Paste your key here...' },
  // The gateway URL carries the account and gateway ids the Pi SDK needs (cloudflare-gateway.ts).
  { key: CLOUDFLARE_AI_GATEWAY_PROVIDER, label: 'Cloudflare AI Gateway', url: '', placeholder: 'Cloudflare API token', urlPlaceholder: CLOUDFLARE_AI_GATEWAY_URL_EXAMPLE, piOnly: true },
  { key: 'manifest', label: 'Manifest', url: 'https://app.manifest.build/v1', placeholder: 'mnfst_...' },
  { key: 'opencode-go', label: 'OpenCode Go', url: 'https://opencode.ai/zen/go/v1', placeholder: 'Paste your key here...' },
  { key: 'custom', label: 'Custom', url: '', placeholder: 'Paste your key here...' },
]

/**
 * Presets without a Pi SDK provider entry that nonetheless expose a known
 * OpenAI-compatible protocol. They behave like 'custom' on submit (customEndpoint
 * gets pinned to openai-completions) but stay branded in the dropdown.
 */
const OPENAI_COMPAT_CUSTOM_URL_PRESETS: ReadonlySet<string> = new Set(['manifest', 'opencode-go'])

// OpenAI provider presets - for Codex backend
// Only direct OpenAI is supported; 3PP providers (OpenRouter, Vercel, Ollama) should be
// configured via the Anthropic/Claude connection which routes through the Claude Agent SDK.
const OPENAI_PRESETS: Preset[] = [
  { key: 'openai', label: 'OpenAI', url: '' },
]

// Pi provider presets - unified API for 20+ LLM providers
const PI_PRESETS: Preset[] = [
  { key: 'pi', label: 'Shiori Backend (Direct)', url: '' },
  { key: 'openrouter', label: 'OpenRouter', url: 'https://openrouter.ai/api' },
  { key: 'custom', label: 'Custom', url: '' },
]

// Google AI Studio preset - single endpoint, no custom URL needed
const GOOGLE_PRESETS: Preset[] = [
  { key: 'google', label: 'Google AI Studio', url: '' },
]

const COMPAT_ANTHROPIC_DEFAULTS = 'claude-sonnet-4-6, claude-opus-4-6, claude-haiku-4-5-20251001'
const CLAUDE_CODE_DEFAULT_MAIN_MODEL = 'claude-sonnet-4-6'
const COMPAT_OPENAI_DEFAULTS = 'openai/gpt-5.2-codex, openai/gpt-5.1-codex-mini'
const COMPAT_MINIMAX_DEFAULTS = 'MiniMax-M2.5, MiniMax-M2.5-highspeed'
const COMPAT_KIMI_DEFAULTS = 'k3, kimi-for-coding, kimi-for-coding-highspeed'

function getPresetsForProvider(providerType: 'anthropic' | 'openai' | 'pi' | 'google' | 'pi_api_key'): Preset[] {
  if (providerType === 'pi_api_key') return ANTHROPIC_PRESETS
  if (providerType === 'google') return GOOGLE_PRESETS
  if (providerType === 'pi') return PI_PRESETS
  if (providerType === 'openai') return OPENAI_PRESETS
  // Anthropic mode: exclude presets that only work via Pi SDK
  return ANTHROPIC_PRESETS.filter(p => !p.piOnly)
}

function getPresetForUrl(url: string, presets: Preset[]): PresetKey {
  const match = presets.find(p => p.key !== 'custom' && p.url === url)
  return match?.key ?? 'custom'
}

function parseModelList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

// ============================================================
// Pi model tier selection (for providers with many models)
// ============================================================

export function ApiKeyInput({
  status,
  errorMessage,
  onSubmit,
  formId = "api-key-form",
  disabled,
  providerType = 'anthropic',
  initialValues,
}: ApiKeyInputProps) {
  // Get presets based on provider type
  const presets = getPresetsForProvider(providerType)
  const defaultPreset = presets[0]

  // Compute initial preset: explicit (Pi piAuthProvider), derived from URL, or default
  const initialPreset = initialValues?.activePreset
    ?? (initialValues?.baseUrl ? getPresetForUrl(initialValues.baseUrl, presets) : defaultPreset.key)

  const { t } = useTranslation()
  const [apiKey, setApiKey] = useState(initialValues?.apiKey ?? '')
  const [showValue, setShowValue] = useState(false)
  const [baseUrl, setBaseUrl] = useState(initialValues?.baseUrl ?? defaultPreset.url)
  const [activePreset, setActivePreset] = useState<PresetKey>(initialPreset)
  const [lastNonCustomPreset, setLastNonCustomPreset] = useState<PresetKey | null>(
    initialPreset !== 'custom' ? initialPreset : defaultPreset.key
  )
  const [connectionDefaultModel, setConnectionDefaultModel] = useState(initialValues?.connectionDefaultModel ?? '')
  const [protocolMode, setProtocolMode] = useState<CustomProtocolMode>(
    initialValues?.claudeCodeKernel
      ? 'claude-code'
      : (initialValues?.customApi ?? 'openai-completions')
  )
  const [claudeAuthHeader, setClaudeAuthHeader] = useState<ClaudeAuthHeader>(
    initialValues?.claudeAuthHeader ?? 'bearer_token'
  )
  const initialClaudeMain =
    initialValues?.claudeModelMapping?.main ||
    (initialValues?.claudeCodeKernel
      ? (initialValues.connectionDefaultModel || initialValues.models?.[0] || '')
      : CLAUDE_CODE_DEFAULT_MAIN_MODEL)
  const initialClaudeOpus = initialValues?.claudeModelMapping?.opus ?? ''
  const initialClaudeSonnet = initialValues?.claudeModelMapping?.sonnet ?? ''
  const initialClaudeHaiku = initialValues?.claudeModelMapping?.haiku ?? ''
  const initialMappedSet = new Set(
    [initialClaudeMain, initialClaudeOpus, initialClaudeSonnet, initialClaudeHaiku]
      .map(s => s.trim())
      .filter(Boolean),
  )
  const initialClaudeExtra = initialValues?.claudeCodeKernel
    ? (initialValues.models ?? [])
        .map(s => s.trim())
        .filter(id => id && !initialMappedSet.has(id))
        .join(', ')
    : ''
  const [claudeMainModel, setClaudeMainModel] = useState(initialClaudeMain)
  const [claudeOpusModel, setClaudeOpusModel] = useState(initialClaudeOpus)
  const [claudeSonnetModel, setClaudeSonnetModel] = useState(initialClaudeSonnet)
  const [claudeHaikuModel, setClaudeHaikuModel] = useState(initialClaudeHaiku)
  const [claudeExtraModels, setClaudeExtraModels] = useState(initialClaudeExtra)
  const [testBeforeSave, setTestBeforeSave] = useState(false)
  const [modelError, setModelError] = useState<string | null>(null)

  // Live custom/relay endpoint model discovery (/v1/models)
  const [fetchedModels, setFetchedModels] = useState<Array<{ id: string; displayName?: string }>>([])
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchModelsError, setFetchModelsError] = useState<string | null>(null)
  const [inlineModelFilter, setInlineModelFilter] = useState('')
  const [manualModelDraft, setManualModelDraft] = useState('')
  const [openCustomPicker, setOpenCustomPicker] = useState<'main' | 'opus' | 'sonnet' | 'haiku' | 'extra' | 'default' | null>(null)
  const [customPickerFilter, setCustomPickerFilter] = useState('')
  const [customPickerPosition, setCustomPickerPosition] = useState<{ top: number; left: number; width: number } | null>(null)
  const customPickerFilterRef = useRef<HTMLInputElement>(null)

  // Bedrock auth state
  const [bedrockAuthMethod, setBedrockAuthMethod] = useState<'iam_credentials' | 'environment'>('iam_credentials')
  const [awsAccessKeyId, setAwsAccessKeyId] = useState('')
  const [awsSecretAccessKey, setAwsSecretAccessKey] = useState('')
  const [awsSessionToken, setAwsSessionToken] = useState('')
  const [awsRegion, setAwsRegion] = useState('us-east-1')

  // Pi model tier state (for providers with many models like OpenRouter, Vercel)
  const [piModels, setPiModels] = useState<PiModelInfo[]>([])
  const [piModelsLoading, setPiModelsLoading] = useState(false)
  const [bestModel, setBestModel] = useState('')
  const [defaultModel, setDefaultModel] = useState('')
  const [cheapModel, setCheapModel] = useState('')
  const [openTier, setOpenTier] = useState<string | null>(null)
  const [tierFilter, setTierFilter] = useState('')
  const [tierDropdownPosition, setTierDropdownPosition] = useState<{ top: number; left: number; width: number } | null>(null)
  const [showAdvancedTiers, setShowAdvancedTiers] = useState(false)
  const tierFilterInputRef = useRef<HTMLInputElement>(null)
  const hydratedTierProviderRef = useRef<string | null>(null)

  const isDisabled = disabled || status === 'validating'

  const handleFetchCustomModels = useCallback(async () => {
    const trimmedUrl = baseUrl.trim()
    if (!trimmedUrl) {
      setFetchModelsError(t("apiSetup.baseUrlRequiredForFetch", "请先填写接口地址 (Base URL)"))
      return
    }
    if (!window.electronAPI?.fetchCustomEndpointModels) return

    setFetchingModels(true)
    setFetchModelsError(null)
    try {
      const result = await window.electronAPI.fetchCustomEndpointModels({
        baseUrl: trimmedUrl,
        apiKey: apiKey.trim(),
        connectionSlug: initialValues?.connectionSlug,
        protocol: activePreset === 'custom' ? protocolMode : 'openai-completions',
        claudeAuthHeader,
      })
      if (!result.success || result.models.length === 0) {
        setFetchedModels([])
        setFetchModelsError(result.error || t("apiSetup.fetchModelsFailed", "未能拉取到模型列表，请手动输入"))
        return
      }

      setFetchedModels(result.models)
      const ids = result.models.map(m => m.id)
      const idSet = new Set(ids)

      if (activePreset === 'custom' && protocolMode === 'claude-code') {
        if (!claudeMainModel.trim() || (claudeMainModel === CLAUDE_CODE_DEFAULT_MAIN_MODEL && !idSet.has(claudeMainModel))) {
          const preferred =
            ids.find(id => /sonnet/i.test(id)) ??
            ids.find(id => /claude/i.test(id)) ??
            ids[0]!
          setClaudeMainModel(preferred)
          setModelError(null)
        }
        // If user hasn't picked extra models yet, include all other fetched models so they aren't lost
        if (!claudeExtraModels.trim() && ids.length > 1) {
          setClaudeExtraModels(ids.join(', '))
        }
      } else {
        const placeholderIds = [
          ...parseModelList(COMPAT_ANTHROPIC_DEFAULTS),
          ...parseModelList(COMPAT_OPENAI_DEFAULTS),
        ]
        const currentSelected = parseModelList(connectionDefaultModel)
        const nextSelected = resolveInitialFetchedSelection(currentSelected, ids, placeholderIds)
        setConnectionDefaultModel(nextSelected.join(', '))
        setInlineModelFilter('')
        setModelError(null)
      }
    } catch (err) {
      setFetchedModels([])
      setFetchModelsError(err instanceof Error ? err.message : t("apiSetup.fetchModelsFailed", "未能拉取到模型列表，请手动输入"))
    } finally {
      setFetchingModels(false)
    }
  }, [activePreset, apiKey, baseUrl, claudeAuthHeader, claudeExtraModels, claudeMainModel, connectionDefaultModel, initialValues?.connectionSlug, protocolMode, t])

  const openCustomModelPicker = (
    slot: 'main' | 'opus' | 'sonnet' | 'haiku' | 'extra' | 'default',
    anchorEl: HTMLElement,
  ) => {
    if (openCustomPicker === slot) {
      setOpenCustomPicker(null)
      setCustomPickerFilter('')
      return
    }
    const rect = anchorEl.getBoundingClientRect()
    const width = Math.max(rect.width, 260)
    const left = Math.min(rect.left, Math.max(12, window.innerWidth - width - 12))
    const spaceBelow = window.innerHeight - rect.bottom
    const top = spaceBelow < 260 ? Math.max(12, rect.top - 260) : rect.bottom + 4
    setCustomPickerPosition({ top, left, width })
    setOpenCustomPicker(slot)
    setCustomPickerFilter('')
    setTimeout(() => customPickerFilterRef.current?.focus(), 0)
  }

  const toggleCommaSeparatedModel = (currentValue: string, modelId: string): string => {
    const existing = parseModelList(currentValue)
    const next = existing.includes(modelId)
      ? existing.filter(id => id !== modelId)
      : [...existing, modelId]
    return next.join(', ')
  }

  const handleSelectCustomFetchedModel = (modelId: string) => {
    if (!openCustomPicker) return
    if (openCustomPicker === 'main') {
      setClaudeMainModel(modelId)
      setModelError(null)
      setOpenCustomPicker(null)
      setCustomPickerFilter('')
    } else if (openCustomPicker === 'opus') {
      setClaudeOpusModel(modelId)
      setOpenCustomPicker(null)
      setCustomPickerFilter('')
    } else if (openCustomPicker === 'sonnet') {
      setClaudeSonnetModel(modelId)
      setOpenCustomPicker(null)
      setCustomPickerFilter('')
    } else if (openCustomPicker === 'haiku') {
      setClaudeHaikuModel(modelId)
      setOpenCustomPicker(null)
      setCustomPickerFilter('')
    } else if (openCustomPicker === 'extra') {
      setClaudeExtraModels(prev => toggleCommaSeparatedModel(prev, modelId))
    } else if (openCustomPicker === 'default') {
      setConnectionDefaultModel(prev => toggleCommaSeparatedModel(prev, modelId))
      setModelError(null)
    }
  }

  const isCustomModelSelected = (modelId: string): boolean => {
    if (openCustomPicker === 'main') return claudeMainModel.trim() === modelId
    if (openCustomPicker === 'opus') return claudeOpusModel.trim() === modelId
    if (openCustomPicker === 'sonnet') return claudeSonnetModel.trim() === modelId
    if (openCustomPicker === 'haiku') return claudeHaikuModel.trim() === modelId
    if (openCustomPicker === 'extra') return parseModelList(claudeExtraModels).includes(modelId)
    if (openCustomPicker === 'default') return parseModelList(connectionDefaultModel).includes(modelId)
    return false
  }

  const isPiApiKeyFlow = providerType === 'pi_api_key'
  const isBedrock = activePreset === 'amazon-bedrock'
  // Hide endpoint/model fields for providers with well-known endpoints handled by the SDK
  const DEFAULT_ENDPOINT_PROVIDERS = new Set(['anthropic', 'openai', 'pi', 'google'])
  const isDefaultProviderPreset = DEFAULT_ENDPOINT_PROVIDERS.has(activePreset)

  // Provider-specific placeholders from the active preset
  const activePresetObj = presets.find(p => p.key === activePreset)
  const apiKeyPlaceholder = activePresetObj?.placeholder
    ?? (providerType === 'google' ? 'AIza...'
    : providerType === 'pi' ? 'pi-...'
    : providerType === 'openai' ? 'sk-...'
    : t("apiSetup.pasteKeyPlaceholder", "粘贴你的 API 密钥..."))

  // Fetch Pi SDK models when a provider is selected in pi_api_key flow.
  // Returns all models sorted by cost (expensive-first) for the searchable tier dropdowns.
  const loadPiModels = useCallback(async (provider: string) => {
    if (!isPiApiKeyFlow || !provider || provider === 'custom' || DEFAULT_ENDPOINT_PROVIDERS.has(provider) || OPENAI_COMPAT_CUSTOM_URL_PRESETS.has(provider)) {
      setPiModels([])
      return
    }
    setPiModelsLoading(true)
    try {
      const result = await window.electronAPI.getPiProviderModels(provider)
      setPiModels(result.models)

      if (hydratedTierProviderRef.current !== provider) {
        const tiers = resolveTierModels(result.models, provider === initialPreset ? initialValues?.models : undefined)
        setBestModel(tiers.best)
        setDefaultModel(tiers.default_)
        setCheapModel(tiers.cheap)
        hydratedTierProviderRef.current = provider
      }
    } catch (err) {
      console.error('[ApiKeyInput] Failed to load models for', provider, err)
      setPiModels([])
    } finally {
      setPiModelsLoading(false)
    }
  }, [isPiApiKeyFlow])

  useEffect(() => {
    loadPiModels(activePreset)
  }, [activePreset, loadPiModels])

  // Whether to show 3 tier dropdowns instead of text input
  const hasPiModels = isPiApiKeyFlow && piModels.length > 0 && !isDefaultProviderPreset && activePreset !== 'custom' && !isBedrock

  const handlePresetSelect = (preset: Preset) => {
    setActivePreset(preset.key)
    if (preset.key !== 'custom') {
      setLastNonCustomPreset(preset.key)
    }
    if (preset.key === 'custom') {
      setBaseUrl('')
    } else {
      setBaseUrl(preset.url)
    }
    setModelError(null)
    // Pre-fill recommended model for Ollama; clear for all others
    // (Default provider presets hide the field entirely, others default to provider model IDs when empty)
    if (preset.key === 'ollama') {
      setConnectionDefaultModel('qwen3-coder')
    } else if (preset.key === 'openrouter' || preset.key === 'vercel-ai-gateway') {
      setConnectionDefaultModel(providerType === 'openai' ? COMPAT_OPENAI_DEFAULTS : COMPAT_ANTHROPIC_DEFAULTS)
    } else if (preset.key === 'minimax-global' || preset.key === 'minimax-cn') {
      setConnectionDefaultModel(COMPAT_MINIMAX_DEFAULTS)
    } else if (preset.key === 'kimi-coding') {
      setConnectionDefaultModel(COMPAT_KIMI_DEFAULTS)
    } else if (preset.key === 'manifest') {
      setConnectionDefaultModel('auto')
    } else if (preset.key === 'custom' || OPENAI_COMPAT_CUSTOM_URL_PRESETS.has(preset.key)) {
      setConnectionDefaultModel(providerType === 'openai' ? COMPAT_OPENAI_DEFAULTS : COMPAT_ANTHROPIC_DEFAULTS)
    } else {
      setConnectionDefaultModel('')
    }
  }

  const handleBaseUrlChange = (value: string) => {
    setBaseUrl(value)
    setFetchedModels([])
    setFetchModelsError(null)
    const presetKey = getPresetForUrl(value, presets)
    const currentPresetObj = presets.find(p => p.key === activePreset)
    const nextPresetState = resolvePresetStateForBaseUrlChange({
      matchedPreset: presetKey,
      activePreset,
      activePresetHasEmptyUrl: currentPresetObj?.url === '',
      lastNonCustomPreset,
    })
    setActivePreset(nextPresetState.activePreset)
    setLastNonCustomPreset(nextPresetState.lastNonCustomPreset)
    setModelError(null)
    if (!connectionDefaultModel.trim()) {
      if (presetKey === 'ollama') {
        setConnectionDefaultModel('qwen3-coder')
      } else if (presetKey === 'manifest') {
        setConnectionDefaultModel('auto')
      } else if (presetKey === 'minimax-global' || presetKey === 'minimax-cn') {
        setConnectionDefaultModel(COMPAT_MINIMAX_DEFAULTS)
      } else if (presetKey === 'kimi-coding') {
        setConnectionDefaultModel(COMPAT_KIMI_DEFAULTS)
      } else if (presetKey === 'openrouter' || presetKey === 'vercel-ai-gateway' || presetKey === 'custom' || OPENAI_COMPAT_CUSTOM_URL_PRESETS.has(presetKey)) {
        setConnectionDefaultModel(providerType === 'openai' ? COMPAT_OPENAI_DEFAULTS : COMPAT_ANTHROPIC_DEFAULTS)
      }
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()

    const effectivePiAuthProvider = isPiApiKeyFlow
      ? resolvePiAuthProviderForSubmit(activePreset, lastNonCustomPreset)
      : undefined

    if (activePreset === CLOUDFLARE_AI_GATEWAY_PROVIDER && !parseCloudflareGatewayUrl(baseUrl)) {
      setModelError(`Enter your gateway URL: ${CLOUDFLARE_AI_GATEWAY_URL_EXAMPLE}`)
      return
    }

    // Pi API key flow with tier dropdowns — submit selected models
    if (hasPiModels) {
      if (!bestModel || !defaultModel || !cheapModel) {
        setModelError('Please select a model for each tier.')
        return
      }
      const models: string[] = [bestModel, defaultModel, cheapModel]
      onSubmit({
        apiKey: apiKey.trim(),
        baseUrl: baseUrl.trim() || undefined,
        connectionDefaultModel: bestModel,
        models,
        piAuthProvider: effectivePiAuthProvider,
        modelSelectionMode: 'userDefined3Tier',
      })
      return
    }

    // Bedrock — routes through Pi SDK with piAuthProvider='amazon-bedrock'.
    // Submit with auth method and optional IAM credentials.
    if (isBedrock) {
      if (bedrockAuthMethod === 'iam_credentials' && !awsAccessKeyId.trim()) {
        setModelError('Access Key ID is required for IAM authentication.')
        return
      }
      if (bedrockAuthMethod === 'iam_credentials' && !awsSecretAccessKey.trim()) {
        setModelError('Secret Access Key is required for IAM authentication.')
        return
      }
      const parsedModels = parseModelList(connectionDefaultModel)
      onSubmit({
        apiKey: '',
        piAuthProvider: effectivePiAuthProvider,
        bedrockAuthMethod,
        awsRegion: awsRegion.trim() || 'us-east-1',
        ...(bedrockAuthMethod === 'iam_credentials' ? {
          iamCredentials: {
            accessKeyId: awsAccessKeyId.trim(),
            secretAccessKey: awsSecretAccessKey.trim(),
            ...(awsSessionToken.trim() ? { sessionToken: awsSessionToken.trim() } : {}),
          },
        } : {}),
        connectionDefaultModel: parsedModels[0],
        models: parsedModels.length > 0 ? parsedModels : undefined,
      })
      return
    }

    const effectiveBaseUrl = baseUrl.trim()

    const isUsingDefaultEndpoint = isDefaultProviderPreset || !effectiveBaseUrl

    if (activePreset === 'custom' && !isUsingDefaultEndpoint && protocolMode === 'claude-code') {
      const main = claudeMainModel.trim()
      const opus = claudeOpusModel.trim()
      const sonnet = claudeSonnetModel.trim()
      const haiku = claudeHaikuModel.trim()
      const extra = parseModelList(claudeExtraModels)

      if (!main) {
        setModelError(t("apiSetup.claudeMainModelRequired", "请填写主模型 (ANTHROPIC_MODEL)。"))
        return
      }

      const claudeModelMapping: ClaudeModelMapping = {
        main,
        ...(opus ? { opus } : {}),
        ...(sonnet ? { sonnet } : {}),
        ...(haiku ? { haiku } : {}),
      }
      const dedupedModels = Array.from(
        new Set([main, opus, sonnet, haiku, ...extra].filter(Boolean)),
      )

      onSubmit({
        apiKey: apiKey.trim(),
        baseUrl: effectiveBaseUrl,
        connectionDefaultModel: main,
        models: dedupedModels,
        modelSelectionMode: 'custom',
        claudeCodeKernel: true,
        claudeAuthHeader,
        claudeModelMapping,
        skipConnectionTest: !testBeforeSave,
      })
      return
    }

    const parsedModels = mergeUniqueModels(
      parseModelList(connectionDefaultModel),
      parseModelList(manualModelDraft),
    )
    const isCustomEndpointFlow = !isDefaultProviderPreset && !!effectiveBaseUrl
    if (isCustomEndpointFlow && parsedModels.length === 0) {
      setModelError(t("apiSetup.customModelsRequired", "请先拉取并勾选至少一个模型，或手动输入模型 ID。"))
      return
    }

    // Include custom endpoint protocol when user configured a custom base URL.
    // Branded openai-compat presets (e.g. Manifest) are pinned to openai-completions
    // and routed via the Pi SDK's openai adapter.
    const customApi: CustomEndpointApi = protocolMode === 'anthropic-messages'
      ? 'anthropic-messages'
      : 'openai-completions'
    const { customEndpoint, piAuthProvider: resolvedPiAuthProvider } = resolveCustomEndpointPayload({
      activePreset,
      baseUrl: effectiveBaseUrl,
      customApi,
      brandedOpenAiCompatPresets: OPENAI_COMPAT_CUSTOM_URL_PRESETS,
      fallbackPiAuthProvider: effectivePiAuthProvider,
    })

    onSubmit({
      apiKey: apiKey.trim(),
      baseUrl: isUsingDefaultEndpoint ? undefined : effectiveBaseUrl,
      connectionDefaultModel: parsedModels[0],
      models: parsedModels.length > 0 ? parsedModels : undefined,
      piAuthProvider: resolvedPiAuthProvider,
      modelSelectionMode: customEndpoint
        ? 'custom'
        : isPiApiKeyFlow
          ? (parsedModels.length > 0 ? 'userDefined3Tier' : 'automaticallySyncedFromProvider')
          : undefined,
      customEndpoint,
      skipConnectionTest: isCustomEndpointFlow ? !testBeforeSave : false,
    })
  }

  const tierConfigs = [
    { key: 'best', label: t("apiSetup.tierBest", "最强"), desc: t("apiSetup.tierBestDesc", "复杂推理与核心任务"), value: bestModel, onChange: setBestModel },
    { key: 'balanced', label: t("apiSetup.tierBalanced", "均衡"), desc: t("apiSetup.tierBalancedDesc", "日常默认使用"), value: defaultModel, onChange: setDefaultModel },
    { key: 'fast', label: t("apiSetup.tierFast", "快速"), desc: t("apiSetup.tierFastDesc", "摘要与轻量辅助"), value: cheapModel, onChange: setCheapModel },
  ]
  const activeTierConfig = openTier ? tierConfigs.find(cfg => cfg.key === openTier) : null

  const QUICK_PRESET_KEYS = new Set<PresetKey>(['anthropic', 'openai', 'google', 'deepseek', 'openrouter', 'custom'])
  const quickPresets = presets.filter(p => QUICK_PRESET_KEYS.has(p.key))
  const morePresets = presets.filter(p => !QUICK_PRESET_KEYS.has(p.key))
  const activeMorePreset = morePresets.find(p => p.key === activePreset)
  const getPresetDisplayLabel = (preset: Preset) =>
    preset.key === 'custom'
      ? t("apiSetup.customEndpointPreset", "自定义 / 中转")
      : preset.key === 'google'
        ? 'Google'
        : preset.label

  return (
    <form id={formId} onSubmit={handleSubmit} className="space-y-5">
      {/* Provider Quick Picker + More Dropdown — shown first so users know which key to paste */}
      {presets.length > 1 && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <Label>{t("apiSetup.provider", "服务商")}</Label>
            {morePresets.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  disabled={isDisabled}
                  className={cn(
                    "motion-press flex h-control-sm items-center gap-1 rounded-full pl-2.5 pr-2 text-label-sm font-medium ring-1 ring-inset transition-colors",
                    activeMorePreset
                      ? "bg-accent-tint text-accent ring-accent/30"
                      : "text-secondary ring-border hover:bg-fill-hover hover:text-foreground data-[state=open]:bg-fill-hover data-[state=open]:text-foreground",
                  )}
                >
                  {activeMorePreset ? activeMorePreset.label : t("apiSetup.moreProviders", "更多服务商")}
                  <ChevronDown className="size-2.5 text-tertiary" />
                </DropdownMenuTrigger>
                <StyledDropdownMenuContent align="end" className="z-floating-menu max-h-[280px] overflow-y-auto">
                  {morePresets.map((preset) => (
                    <StyledDropdownMenuItem
                      key={preset.key}
                      onClick={() => handlePresetSelect(preset)}
                      className="justify-between"
                    >
                      {preset.label}
                      <Check className={cn("size-3", activePreset === preset.key ? "opacity-100" : "opacity-0")} />
                    </StyledDropdownMenuItem>
                  ))}
                </StyledDropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {quickPresets.length > 0 && (
            <div className="grid grid-cols-3 gap-1.5">
              {quickPresets.map((preset) => {
                const isSelected = activePreset === preset.key
                return (
                  <button
                    key={preset.key}
                    type="button"
                    disabled={isDisabled}
                    onClick={() => handlePresetSelect(preset)}
                    className={cn(
                      "motion-press flex h-8 items-center justify-center rounded-md px-2 text-label-sm font-medium transition-colors",
                      isSelected
                        ? "bg-accent-tint text-accent ring-1 ring-inset ring-accent/40"
                        : "bg-fill-hover/60 text-secondary ring-1 ring-inset ring-border hover:bg-fill-hover hover:text-foreground",
                    )}
                  >
                    <span className="truncate">{getPresetDisplayLabel(preset)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* API Key — hidden for Bedrock (uses IAM/Environment auth) */}
      {!isBedrock && (<div className="space-y-2">
        <Label htmlFor="api-key">{t("apiSetup.apiKey", "API 密钥")}</Label>
        <div className={cn(
          "field-surface relative rounded-md"
        )}>
          <Input
            id="api-key"
            type={showValue ? 'text' : 'password'}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={apiKeyPlaceholder}
            className={cn(
              "pr-10 border-0 bg-transparent shadow-none",
              status === 'error' && "focus-visible:ring-destructive"
            )}
            disabled={isDisabled}
            autoFocus
          />
          <button
            type="button"
            onClick={() => setShowValue(!showValue)}
            className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center text-tertiary hover:text-foreground"
            tabIndex={-1}
            aria-label={showValue ? t('common.hide') : t('common.show')}
          >
            {showValue ? (
              <EyeOff className="size-4" />
            ) : (
              <Eye className="size-4" />
            )}
          </button>
        </div>
      </div>)}

      {/* Base URL input - only shown when a non-default / custom endpoint is selected */}
      {presets.length > 1 && !isDefaultProviderPreset && !isBedrock && (
        <div className="space-y-2">
          <Label htmlFor="base-url">{t("apiSetup.baseUrl", "接口地址 (Base URL)")}</Label>
          <div className={cn(
            "field-surface rounded-md"
          )}>
            <Input
              id="base-url"
              type="text"
              value={baseUrl}
              onChange={(e) => handleBaseUrlChange(e.target.value)}
              placeholder={activePresetObj?.urlPlaceholder ?? "https://your-api-endpoint.com"}
              className="border-0 bg-transparent shadow-none"
              disabled={isDisabled}
            />
          </div>
        </div>
      )}

      {/* Protocol Toggle — visible as soon as Custom preset is selected */}
      {activePreset === 'custom' && !isDefaultProviderPreset && (
        <div className="space-y-2">
          <Label>{t("apiSetup.protocol", "接口协议")}</Label>
          <div className={cn(
            "flex gap-0.5 rounded-md bg-fill-hover p-0.5",
            "bg-foreground-2",
            isDisabled && "opacity-50 pointer-events-none"
          )}>
            {([
              { value: 'openai-completions' as const, label: t("apiSetup.openaiCompat", "OpenAI 兼容") },
              { value: 'anthropic-messages' as const, label: t("apiSetup.anthropicCompat", "Anthropic 兼容") },
              { value: 'claude-code' as const, label: t("apiSetup.claudeCodeKernel", "Claude Code 内核") },
            ]).map(({ value, label }) => (
              <button
                key={value}
                type="button"
                disabled={isDisabled}
                onClick={() => {
                  setProtocolMode(value)
                  setModelError(null)
                  if (value === 'claude-code' && !claudeMainModel.trim()) {
                    setClaudeMainModel(CLAUDE_CODE_DEFAULT_MAIN_MODEL)
                  }
                }}
                className={cn(
                  "flex-1 rounded-sm px-1.5 py-1 text-label-sm font-medium transition-colors duration-micro ease-out-subtle hover:duration-instant",
                  protocolMode === value
                    ? "bg-raised text-foreground shadow-elev-1"
                    : "text-secondary hover:text-foreground"
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="text-label-sm text-tertiary">
            {protocolMode === 'claude-code'
              ? t("apiSetup.claudeCodeKernelHint", "使用内置 Claude Code 官方内核发起请求，支持仅限 Claude Code 客户端的中转站。")
              : t("apiSetup.protocolHint", "大多数第三方中转与兼容服务（One-API、New-API、DashScope、vLLM 等）均使用 OpenAI 兼容协议。")}
          </p>

          {protocolMode === 'claude-code' && (
            <div className="space-y-3 pt-1">
              <div className="space-y-1.5">
                <Label className="text-label-sm font-normal text-secondary">
                  {t("apiSetup.claudeAuthHeader", "认证方式 (Auth Header)")}
                </Label>
                <div className={cn(
                  "flex gap-0.5 rounded-md bg-fill-hover p-0.5",
                  "bg-foreground-2",
                  isDisabled && "opacity-50 pointer-events-none"
                )}>
                  {([
                    { value: 'bearer_token' as const, label: 'Bearer (ANTHROPIC_AUTH_TOKEN)' },
                    { value: 'api_key' as const, label: 'x-api-key (ANTHROPIC_API_KEY)' },
                  ]).map(({ value, label }) => (
                    <button
                      key={value}
                      type="button"
                      disabled={isDisabled}
                      onClick={() => setClaudeAuthHeader(value)}
                      className={cn(
                        "flex-1 rounded-sm px-1.5 py-1 text-caption font-medium transition-colors duration-micro ease-out-subtle hover:duration-instant",
                        claudeAuthHeader === value
                          ? "bg-raised text-foreground shadow-elev-1"
                          : "text-secondary hover:text-foreground"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Model mapping */}
              <div className="space-y-2.5 rounded-lg border border-border/70 bg-foreground-2/40 p-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <Label className="text-label-sm font-medium text-foreground">
                      {t("apiSetup.claudeModelMapping", "模型映射")}
                    </Label>
                    <div className="flex items-center gap-2">
                      {fetchedModels.length > 0 && (
                        <span className="text-caption text-tertiary">
                          {t("apiSetup.fetchedModelsCount", { count: fetchedModels.length, defaultValue: `已获取 ${fetchedModels.length} 个模型` })}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={isDisabled || fetchingModels || !baseUrl.trim()}
                        onClick={handleFetchCustomModels}
                        className={cn(
                          "motion-press inline-flex h-6 items-center gap-1 rounded-md px-2 text-caption font-medium ring-1 ring-inset transition-colors",
                          "bg-raised text-secondary ring-border hover:bg-fill-hover hover:text-foreground",
                          (isDisabled || fetchingModels || !baseUrl.trim()) && "opacity-50 pointer-events-none"
                        )}
                      >
                        {fetchingModels ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <RefreshCw className="size-3" />
                        )}
                        <span>{fetchingModels ? t("apiSetup.fetchingModels", "拉取中...") : t("apiSetup.fetchModels", "拉取模型")}</span>
                      </button>
                    </div>
                  </div>
                  <p className="text-caption text-tertiary">
                    {t(
                      "apiSetup.claudeModelMappingHint",
                      "自动注入 ANTHROPIC_MODEL 与 ANTHROPIC_DEFAULT_*_MODEL；留空的档位默认跟随主模型，避免中转站因未映射官方模型名返回 403/404。"
                    )}
                  </p>
                  {fetchModelsError && (
                    <p className="text-caption text-destructive">{fetchModelsError}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="claude-main-model" className="text-caption font-normal text-secondary">
                    {t("apiSetup.claudeMainModel", "主模型")} <code className="text-[11px] text-tertiary">ANTHROPIC_MODEL</code>{' '}
                    <span className="text-tertiary">· {t("common.required", "必填")}</span>
                  </Label>
                  <div className={cn(
                    "field-surface relative flex items-center rounded-md",
                    modelError && "ring-1 ring-destructive/40"
                  )}>
                    <Input
                      id="claude-main-model"
                      type="text"
                      value={claudeMainModel}
                      onChange={(e) => {
                        setClaudeMainModel(e.target.value)
                        setModelError(null)
                      }}
                      placeholder={t("apiSetup.claudeMainModelPlaceholder", "例如 claude-sonnet-4-6、glm-4.7、deepseek-chat")}
                      className={cn("h-8 border-0 bg-transparent text-label-sm shadow-none", fetchedModels.length > 0 && "pr-8")}
                      disabled={isDisabled}
                    />
                    {fetchedModels.length > 0 && (
                      <button
                        type="button"
                        disabled={isDisabled}
                        onClick={(e) => openCustomModelPicker('main', e.currentTarget.parentElement!)}
                        className="absolute right-1.5 flex size-6 items-center justify-center rounded text-tertiary hover:bg-fill-hover hover:text-foreground"
                        aria-label={t("apiSetup.selectModel", "选择模型...")}
                      >
                        <ChevronDown className="size-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor="claude-opus-model" className="text-caption font-normal text-secondary">
                      {t("apiSetup.claudeOpusModel", "Opus 映射")}
                    </Label>
                    <div className="field-surface relative flex items-center rounded-md">
                      <Input
                        id="claude-opus-model"
                        type="text"
                        value={claudeOpusModel}
                        onChange={(e) => setClaudeOpusModel(e.target.value)}
                        placeholder={t("apiSetup.claudeMappingFollowMain", "留空跟随主模型")}
                        className={cn("h-8 border-0 bg-transparent text-caption shadow-none", fetchedModels.length > 0 && "pr-7")}
                        disabled={isDisabled}
                      />
                      {fetchedModels.length > 0 && (
                        <button
                          type="button"
                          disabled={isDisabled}
                          onClick={(e) => openCustomModelPicker('opus', e.currentTarget.parentElement!)}
                          className="absolute right-1 flex size-6 items-center justify-center rounded text-tertiary hover:bg-fill-hover hover:text-foreground"
                          aria-label={t("apiSetup.selectModel", "选择模型...")}
                        >
                          <ChevronDown className="size-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="claude-sonnet-model" className="text-caption font-normal text-secondary">
                      {t("apiSetup.claudeSonnetModel", "Sonnet 映射")}
                    </Label>
                    <div className="field-surface relative flex items-center rounded-md">
                      <Input
                        id="claude-sonnet-model"
                        type="text"
                        value={claudeSonnetModel}
                        onChange={(e) => setClaudeSonnetModel(e.target.value)}
                        placeholder={t("apiSetup.claudeMappingFollowMain", "留空跟随主模型")}
                        className={cn("h-8 border-0 bg-transparent text-caption shadow-none", fetchedModels.length > 0 && "pr-7")}
                        disabled={isDisabled}
                      />
                      {fetchedModels.length > 0 && (
                        <button
                          type="button"
                          disabled={isDisabled}
                          onClick={(e) => openCustomModelPicker('sonnet', e.currentTarget.parentElement!)}
                          className="absolute right-1 flex size-6 items-center justify-center rounded text-tertiary hover:bg-fill-hover hover:text-foreground"
                          aria-label={t("apiSetup.selectModel", "选择模型...")}
                        >
                          <ChevronDown className="size-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="claude-haiku-model" className="text-caption font-normal text-secondary">
                      {t("apiSetup.claudeHaikuModel", "Haiku / 快速")}
                    </Label>
                    <div className="field-surface relative flex items-center rounded-md">
                      <Input
                        id="claude-haiku-model"
                        type="text"
                        value={claudeHaikuModel}
                        onChange={(e) => setClaudeHaikuModel(e.target.value)}
                        placeholder={t("apiSetup.claudeMappingFollowMain", "留空跟随主模型")}
                        className={cn("h-8 border-0 bg-transparent text-caption shadow-none", fetchedModels.length > 0 && "pr-7")}
                        disabled={isDisabled}
                      />
                      {fetchedModels.length > 0 && (
                        <button
                          type="button"
                          disabled={isDisabled}
                          onClick={(e) => openCustomModelPicker('haiku', e.currentTarget.parentElement!)}
                          className="absolute right-1 flex size-6 items-center justify-center rounded text-tertiary hover:bg-fill-hover hover:text-foreground"
                          aria-label={t("apiSetup.selectModel", "选择模型...")}
                        >
                          <ChevronDown className="size-3" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="claude-extra-models" className="text-caption font-normal text-secondary">
                      {t("apiSetup.claudeExtraModels", "更多可选模型")}{' '}
                      <span className="text-tertiary">· {t("common.optional", "可选")}</span>
                    </Label>
                    {fetchedModels.length > 1 && (
                      <button
                        type="button"
                        disabled={isDisabled}
                        onClick={() => {
                          const allIds = fetchedModels.map(m => m.id)
                          setClaudeExtraModels(mergeUniqueModels(parseModelList(claudeExtraModels), allIds).join(', '))
                        }}
                        className="text-[11px] font-medium text-accent hover:underline cursor-pointer"
                      >
                        {t("apiSetup.importAllFetchedModels", { count: fetchedModels.length, defaultValue: `导入全部 ${fetchedModels.length} 个` })}
                      </button>
                    )}
                  </div>
                  <div className="field-surface relative flex items-center rounded-md">
                    <Input
                      id="claude-extra-models"
                      type="text"
                      value={claudeExtraModels}
                      onChange={(e) => setClaudeExtraModels(e.target.value)}
                      placeholder={t("apiSetup.claudeExtraModelsPlaceholder", "英文逗号分隔，会一并加入对话模型切换列表")}
                      className={cn("h-8 border-0 bg-transparent text-caption shadow-none", fetchedModels.length > 0 && "pr-8")}
                      disabled={isDisabled}
                    />
                    {fetchedModels.length > 0 && (
                      <button
                        type="button"
                        disabled={isDisabled}
                        onClick={(e) => openCustomModelPicker('extra', e.currentTarget.parentElement!)}
                        className="absolute right-1.5 flex size-6 items-center justify-center rounded text-tertiary hover:bg-fill-hover hover:text-foreground"
                        aria-label={t("apiSetup.selectModel", "选择模型...")}
                      >
                        <ChevronDown className="size-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {modelError && (
                  <p className="text-xs text-destructive">{modelError}</p>
                )}
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-label-sm text-secondary select-none">
                <input
                  type="checkbox"
                  checked={testBeforeSave}
                  onChange={(e) => setTestBeforeSave(e.target.checked)}
                  disabled={isDisabled}
                  className="size-3.5 rounded border-border accent-accent"
                />
                <span>{t("apiSetup.testConnectionBeforeSave", "保存前测试默认模型连通性（默认直接保存）")}</span>
              </label>
            </div>
          )}
        </div>
      )}

      {/* Bedrock Auth Section */}
      {isBedrock && (
        <>
          {/* Auth Method Toggle */}
          <div className="space-y-2">
            <Label>Authentication</Label>
            <div className={cn(
              "flex gap-0.5 rounded-md bg-fill-hover p-0.5",
              "bg-foreground-2",
              isDisabled && "opacity-50 pointer-events-none"
            )}>
              {([
                { value: 'iam_credentials' as const, label: 'IAM Credentials' },
                { value: 'environment' as const, label: 'Environment (AWS CLI)' },
              ]).map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  disabled={isDisabled}
                  onClick={() => setBedrockAuthMethod(value)}
                  className={cn(
                    "flex-1 rounded-sm py-1 text-label-sm font-medium transition-colors duration-micro ease-out-subtle hover:duration-instant",
                    bedrockAuthMethod === value
                      ? "bg-raised text-foreground shadow-elev-1"
                      : "text-secondary hover:text-foreground"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* IAM Credential Fields */}
          {bedrockAuthMethod === 'iam_credentials' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="aws-access-key-id" className="text-label-sm font-normal text-secondary">
                  Access Key ID
                </Label>
                <div className="field-surface rounded-md">
                  <Input
                    id="aws-access-key-id"
                    type="text"
                    value={awsAccessKeyId}
                    onChange={(e) => setAwsAccessKeyId(e.target.value)}
                    placeholder="AKIA..."
                    className="border-0 bg-transparent shadow-none"
                    disabled={isDisabled}
                    autoFocus
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="aws-secret-key" className="text-label-sm font-normal text-secondary">
                  Secret Access Key
                </Label>
                <div className="field-surface relative rounded-md">
                  <Input
                    id="aws-secret-key"
                    type={showValue ? 'text' : 'password'}
                    value={awsSecretAccessKey}
                    onChange={(e) => setAwsSecretAccessKey(e.target.value)}
                    placeholder={t("apiSetup.secretAccessKey")}
                    className="pr-10 border-0 bg-transparent shadow-none"
                    disabled={isDisabled}
                  />
                  <button
                    type="button"
                    onClick={() => setShowValue(!showValue)}
                    className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center text-tertiary hover:text-foreground"
                    tabIndex={-1}
                    aria-label={showValue ? t('common.hide') : t('common.show')}
                  >
                    {showValue ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="aws-session-token" className="text-label-sm font-normal text-secondary">
                  Session Token <span className="text-tertiary">· optional</span>
                </Label>
                <div className="field-surface rounded-md">
                  <Input
                    id="aws-session-token"
                    type="text"
                    value={awsSessionToken}
                    onChange={(e) => setAwsSessionToken(e.target.value)}
                    placeholder={t("apiSetup.temporaryCredentials")}
                    className="border-0 bg-transparent shadow-none"
                    disabled={isDisabled}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Environment info */}
          {bedrockAuthMethod === 'environment' && (
            <div className="rounded-md bg-foreground-2 p-3">
              <p className="text-label-sm text-tertiary">
                Uses your existing AWS credential chain — <code className="text-secondary">~/.aws/credentials</code>, <code className="text-secondary">AWS_PROFILE</code>, IAM roles, SSO sessions, and environment variables.
              </p>
            </div>
          )}

          {/* AWS Region */}
          <div className="space-y-1.5">
            <Label htmlFor="aws-region" className="text-label-sm font-normal text-secondary">
              AWS Region
            </Label>
            <div className="field-surface rounded-md">
              <Input
                id="aws-region"
                type="text"
                value={awsRegion}
                onChange={(e) => setAwsRegion(e.target.value)}
                placeholder="us-east-1"
                className="border-0 bg-transparent shadow-none"
                disabled={isDisabled}
              />
            </div>
          </div>
        </>
      )}

      {/* Model Selection — 3 tier dropdowns for Pi providers, text input for custom/compat */}
      {hasPiModels ? (
        <div className="space-y-2.5">
          {piModelsLoading ? (
            <div className="flex items-center gap-2 py-2 text-tertiary">
              <Loader2 className="size-3.5 animate-spin" />
              <span className="text-xs">{t("apiSetup.loadingModels")}</span>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setShowAdvancedTiers((prev) => !prev)}
                className="flex w-full items-center justify-between rounded-md bg-fill-hover/60 px-3 py-2 text-left text-label-sm text-secondary ring-1 ring-inset ring-border hover:bg-fill-hover hover:text-foreground"
              >
                <span className="truncate">
                  {t("apiSetup.autoSelectedModels", "已自动匹配默认模型")}：
                  <span className="font-medium text-foreground">
                    {piModels.find(m => m.id === bestModel)?.name ?? bestModel}
                  </span>
                </span>
                <span className="ml-2 flex shrink-0 items-center gap-1 text-caption text-tertiary">
                  {showAdvancedTiers
                    ? t("apiSetup.hideAdvancedModels", "收起")
                    : t("apiSetup.customizeModels", "自定义")}
                  <ChevronDown className={cn("size-3 transition-transform", showAdvancedTiers && "rotate-180")} />
                </span>
              </button>

              {showAdvancedTiers && tierConfigs.map(({ key, label, desc, value }) => (
                <div key={key} className="space-y-1.5">
                  <Label className="text-label-sm font-normal text-secondary">
                    {label}{' '}
                    <span className="text-tertiary">· {desc}</span>
                  </Label>
                  <button
                    type="button"
                    disabled={isDisabled}
                    onClick={(e) => {
                      if (openTier === key) {
                        setOpenTier(null)
                        setTierFilter('')
                      } else {
                        const rect = e.currentTarget.getBoundingClientRect()
                        setTierDropdownPosition({ top: rect.bottom + 4, left: rect.left, width: rect.width })
                        setOpenTier(key)
                        setTierFilter('')
                        setTimeout(() => tierFilterInputRef.current?.focus(), 0)
                      }
                    }}
                    className={cn(
                      "field-surface flex h-9 w-full items-center justify-between rounded-md px-3 text-label",
                      isDisabled && "opacity-50 pointer-events-none"
                    )}
                  >
                    <span className="truncate text-foreground">
                      {piModels.find(m => m.id === value)?.name ?? t("apiSetup.selectModel", "选择模型...")}
                    </span>
                    <ChevronDown className="size-3 shrink-0 text-tertiary" />
                  </button>
                </div>
              ))}
              {activeTierConfig && tierDropdownPosition && (
                <>
                  <div
                    className="fixed inset-0 z-floating-backdrop"
                    onClick={() => { setOpenTier(null); setTierFilter('') }}
                  />
                  <div
                    className="popover-styled fixed z-floating-menu min-w-[200px] overflow-hidden text-foreground"
                    style={{
                      top: tierDropdownPosition.top,
                      left: tierDropdownPosition.left,
                      width: tierDropdownPosition.width,
                    }}
                  >
                    <CommandPrimitive
                      className="min-w-[200px]"
                      shouldFilter={false}
                    >
                      <div className="border-b border-subtle px-3 py-2">
                        <CommandPrimitive.Input
                          ref={tierFilterInputRef}
                          value={tierFilter}
                          onValueChange={setTierFilter}
                          placeholder={t("apiSetup.searchModels")}
                          autoFocus
                          className="w-full bg-transparent text-label outline-none placeholder:text-tertiary placeholder:select-none"
                        />
                      </div>
                      <CommandPrimitive.List className="max-h-[240px] overflow-y-auto p-1">
                        {piModels
                          .filter(m => m.name.toLowerCase().includes(tierFilter.toLowerCase()))
                          .map((model) => (
                            <CommandPrimitive.Item
                              key={model.id}
                              value={model.id}
                              onSelect={() => {
                                activeTierConfig.onChange(model.id)
                                setOpenTier(null)
                                setTierFilter('')
                              }}
                              className={cn(
                                "flex min-h-row-menu cursor-pointer select-none items-center justify-between gap-3 rounded-md px-3 text-label",
                                "outline-none data-[selected=true]:bg-fill-hover"
                              )}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="truncate">{model.name}</span>
                                {model.reasoning && (
                                  <span className="shrink-0 text-caption text-tertiary">reasoning</span>
                                )}
                              </div>
                              <Check className={cn("size-3 shrink-0", activeTierConfig.value === model.id ? "opacity-100" : "opacity-0")} />
                            </CommandPrimitive.Item>
                          ))}
                      </CommandPrimitive.List>
                    </CommandPrimitive>
                  </div>
                </>
              )}
              {modelError && (
                <p className="text-xs text-destructive">{modelError}</p>
              )}
            </>
          )}
        </div>
      ) : !isDefaultProviderPreset && !(activePreset === 'custom' && protocolMode === 'claude-code') && (() => {
        const selectedModels = parseModelList(connectionDefaultModel)
        const selectedSet = new Set(selectedModels)
        const currentDefaultModel = selectedModels[0]
        const filterText = inlineModelFilter.trim().toLowerCase()
        const filteredFetched = filterText
          ? fetchedModels.filter(m =>
              m.id.toLowerCase().includes(filterText) ||
              (m.displayName?.toLowerCase().includes(filterText) ?? false),
            )
          : fetchedModels
        const filteredFetchedIds = filteredFetched.map(m => m.id)
        const allFilteredSelected =
          filteredFetchedIds.length > 0 && filteredFetchedIds.every(id => selectedSet.has(id))

        const commitSelectedModels = (next: string[]) => {
          setConnectionDefaultModel(next.join(', '))
          setModelError(null)
        }

        const handleAddManualModels = () => {
          const incoming = parseModelList(manualModelDraft)
          if (incoming.length === 0) return
          commitSelectedModels(mergeUniqueModels(selectedModels, incoming))
          setManualModelDraft('')
        }

        return (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="custom-manual-model-input" className="font-normal text-secondary">
                {t("apiSetup.availableModels", "可用模型")}{' '}
                <span className="text-tertiary">
                  {selectedModels.length > 0
                    ? `· ${t("apiSetup.selectedModelsCount", { count: selectedModels.length, defaultValue: `已选 ${selectedModels.length} 个` })}`
                    : `· ${!isBedrock && baseUrl.trim() ? t("common.required", "必填") : t("common.optional", "可选")}`}
                </span>
              </Label>
              {!isBedrock && baseUrl.trim() && (
                <button
                  type="button"
                  disabled={isDisabled || fetchingModels}
                  onClick={handleFetchCustomModels}
                  className={cn(
                    "motion-press inline-flex h-6 items-center gap-1 rounded-md px-2 text-caption font-medium ring-1 ring-inset transition-colors cursor-pointer",
                    "bg-raised text-secondary ring-border hover:bg-fill-hover hover:text-foreground",
                    (isDisabled || fetchingModels) && "opacity-50 pointer-events-none"
                  )}
                >
                  {fetchingModels ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3" />
                  )}
                  <span>{fetchingModels ? t("apiSetup.fetchingModels", "拉取中...") : t("apiSetup.fetchModels", "拉取模型")}</span>
                </button>
              )}
            </div>

            {/* Inline searchable multi-select checklist once models are fetched */}
            {fetchedModels.length > 0 && (
              <div className="overflow-hidden rounded-lg border border-border bg-foreground-2/40">
                <div className="flex items-center gap-2 border-b border-subtle px-2.5 py-1.5">
                  <Search className="size-3.5 shrink-0 text-tertiary" />
                  <input
                    type="text"
                    value={inlineModelFilter}
                    onChange={(e) => setInlineModelFilter(e.target.value)}
                    placeholder={t("apiSetup.searchModelsCount", { count: fetchedModels.length, defaultValue: `搜索 ${fetchedModels.length} 个模型…` })}
                    disabled={isDisabled}
                    className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
                  />
                  <button
                    type="button"
                    disabled={isDisabled || filteredFetchedIds.length === 0}
                    onClick={() => {
                      commitSelectedModels(
                        allFilteredSelected
                          ? deselectFilteredModels(selectedModels, filteredFetchedIds)
                          : selectFilteredModels(selectedModels, filteredFetchedIds),
                      )
                    }}
                    className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-fill-hover cursor-pointer disabled:opacity-40"
                  >
                    {allFilteredSelected
                      ? (filterText ? t("apiSetup.deselectFiltered", "取消筛选") : t("apiSetup.deselectAll", "全不选"))
                      : (filterText
                          ? t("apiSetup.selectFiltered", { count: filteredFetchedIds.length, defaultValue: `选筛选 (${filteredFetchedIds.length})` })
                          : t("apiSetup.selectAll", "全选"))}
                  </button>
                  {selectedModels.length > 0 && (
                    <button
                      type="button"
                      disabled={isDisabled}
                      onClick={() => commitSelectedModels([])}
                      className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-tertiary hover:bg-fill-hover hover:text-foreground cursor-pointer"
                    >
                      {t("common.clear", "清空")}
                    </button>
                  )}
                </div>

                <div className="max-h-52 overflow-y-auto p-1 space-y-0.5">
                  {filteredFetched.length === 0 ? (
                    <div className="px-2 py-4 text-center text-caption text-tertiary">
                      {t("apiSetup.noMatchingModels", "没有匹配的模型")}
                    </div>
                  ) : (
                    filteredFetched.map((model) => {
                      const checked = selectedSet.has(model.id)
                      const isDefault = currentDefaultModel === model.id
                      return (
                        <div
                          key={model.id}
                          onClick={() => !isDisabled && commitSelectedModels(toggleModelSelection(selectedModels, model.id))}
                          className={cn(
                            "group flex items-center gap-2 rounded-md px-2 py-1.5 text-xs cursor-pointer select-none transition-colors",
                            checked ? "bg-fill-subtle/70 text-foreground" : "text-secondary hover:bg-fill-hover",
                          )}
                        >
                          <span
                            className={cn(
                              "flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                              checked
                                ? "border-accent bg-accent text-accent-fg"
                                : "border-border bg-transparent",
                            )}
                          >
                            {checked && <Check className="size-2.5" />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-[11.5px]">{model.id}</div>
                            {model.displayName && model.displayName !== model.id && (
                              <div className="truncate text-[10.5px] text-tertiary">{model.displayName}</div>
                            )}
                          </div>
                          {isDefault ? (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-accent-tint px-1.5 py-0.5 text-[10px] font-medium text-accent-text">
                              <Star className="size-2.5 fill-current" />
                              <span>{t("apiSetup.defaultBadge", "默认")}</span>
                            </span>
                          ) : checked ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                commitSelectedModels(setDefaultCustomModel(selectedModels, model.id))
                              }}
                              className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] text-tertiary opacity-0 transition-opacity group-hover:opacity-100 hover:bg-fill-hover hover:text-foreground cursor-pointer"
                            >
                              {t("apiSetup.setAsDefault", "设为默认")}
                            </button>
                          ) : null}
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            )}

            {/* Selected summary (compact chips for <= 8 models, summary bar for large selections) */}
            {selectedModels.length > 0 && (
              selectedModels.length <= 8 ? (
                <div className="flex flex-wrap gap-1">
                  {selectedModels.map((id, idx) => (
                    <span
                      key={id}
                      className={cn(
                        "inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px]",
                        idx === 0
                          ? "border-accent/40 bg-accent-tint/60 text-foreground"
                          : "border-border bg-raised text-secondary",
                      )}
                    >
                      {idx === 0 && <Star className="size-2.5 shrink-0 fill-current text-accent" />}
                      <span className="truncate">{id}</span>
                      {idx > 0 && (
                        <button
                          type="button"
                          title={t("apiSetup.setAsDefault", "设为默认")}
                          onClick={() => commitSelectedModels(setDefaultCustomModel(selectedModels, id))}
                          className="text-tertiary hover:text-accent cursor-pointer"
                        >
                          <Star className="size-2.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove ${id}`}
                        onClick={() => commitSelectedModels(toggleModelSelection(selectedModels, id))}
                        className="text-tertiary hover:text-foreground cursor-pointer"
                      >
                        <X className="size-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 rounded-md bg-foreground-2/60 px-2.5 py-1.5 text-[11.5px] text-secondary">
                  <span className="truncate">
                    {t("apiSetup.selectedSummaryWithDefault", {
                      count: selectedModels.length,
                      defaultModel: currentDefaultModel,
                      defaultValue: `已选 ${selectedModels.length} 个模型 · 默认：${currentDefaultModel}`,
                    })}
                  </span>
                </div>
              )
            )}

            {/* Manual model ID entry (works both standalone without /v1/models and to append extra models) */}
            <div className={cn(
              "field-surface flex items-center gap-1 rounded-md pr-1",
              modelError && "ring-1 ring-destructive/40"
            )}>
              <Input
                id="custom-manual-model-input"
                type="text"
                value={manualModelDraft}
                onChange={(e) => {
                  setManualModelDraft(e.target.value)
                  setModelError(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && manualModelDraft.trim()) {
                    e.preventDefault()
                    handleAddManualModels()
                  }
                }}
                placeholder={
                  fetchedModels.length > 0
                    ? t("apiSetup.addManualModelPlaceholder", "手动补充模型 ID（逗号分隔，回车添加）")
                    : t("apiSetup.defaultModelPlaceholder", "点击右上角「拉取模型」，或手动输入模型 ID（逗号分隔）")
                }
                className="h-8 border-0 bg-transparent text-xs shadow-none"
                disabled={isDisabled}
              />
              {manualModelDraft.trim() && (
                <button
                  type="button"
                  disabled={isDisabled}
                  onClick={handleAddManualModels}
                  className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded bg-fill-hover px-2 text-[11px] font-medium text-foreground hover:bg-fill-pressed cursor-pointer"
                >
                  <Plus className="size-3" />
                  <span>{t("common.add", "添加")}</span>
                </button>
              )}
            </div>

            {fetchModelsError && (
              <p className="text-xs text-destructive">{fetchModelsError}</p>
            )}
            {modelError && (
              <p className="text-xs text-destructive">{modelError}</p>
            )}

            {!isBedrock && baseUrl.trim() && (
              <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-label-sm text-secondary select-none">
                <input
                  type="checkbox"
                  checked={testBeforeSave}
                  onChange={(e) => setTestBeforeSave(e.target.checked)}
                  disabled={isDisabled}
                  className="size-3.5 rounded border-border accent-accent"
                />
                <span>{t("apiSetup.testConnectionBeforeSave", "保存前测试默认模型连通性（默认直接保存）")}</span>
              </label>
            )}
          </div>
        )
      })()}

      {/* Searchable dropdown for live-fetched custom endpoint models */}
      {openCustomPicker && customPickerPosition && fetchedModels.length > 0 && (
        <>
          <div
            className="fixed inset-0 z-floating-backdrop"
            onClick={() => {
              setOpenCustomPicker(null)
              setCustomPickerFilter('')
            }}
          />
          <div
            className="popover-styled fixed z-floating-menu min-w-[240px] overflow-hidden text-foreground"
            style={{
              top: customPickerPosition.top,
              left: customPickerPosition.left,
              width: customPickerPosition.width,
            }}
          >
            <CommandPrimitive className="min-w-[240px]" shouldFilter={false}>
              <div className="border-b border-subtle px-3 py-2">
                <CommandPrimitive.Input
                  ref={customPickerFilterRef}
                  value={customPickerFilter}
                  onValueChange={setCustomPickerFilter}
                  placeholder={t("apiSetup.searchModels", "搜索模型...")}
                  autoFocus
                  className="w-full bg-transparent text-label outline-none placeholder:text-tertiary placeholder:select-none"
                />
              </div>
              <CommandPrimitive.List className="max-h-[240px] overflow-y-auto p-1">
                {fetchedModels
                  .filter(m => {
                    const q = customPickerFilter.trim().toLowerCase()
                    if (!q) return true
                    return m.id.toLowerCase().includes(q) || (m.displayName?.toLowerCase().includes(q) ?? false)
                  })
                  .map((model) => {
                    const selected = isCustomModelSelected(model.id)
                    return (
                      <CommandPrimitive.Item
                        key={model.id}
                        value={model.id}
                        onSelect={() => handleSelectCustomFetchedModel(model.id)}
                        className={cn(
                          "flex min-h-row-menu cursor-pointer select-none items-center justify-between gap-2 rounded-md px-3 py-1 text-label-sm",
                          "outline-none data-[selected=true]:bg-fill-hover"
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-caption text-foreground">{model.id}</div>
                          {model.displayName && (
                            <div className="truncate text-[11px] text-tertiary">{model.displayName}</div>
                          )}
                        </div>
                        <Check className={cn("size-3 shrink-0", selected ? "opacity-100" : "opacity-0")} />
                      </CommandPrimitive.Item>
                    )
                  })}
              </CommandPrimitive.List>
            </CommandPrimitive>
          </div>
        </>
      )}

      {/* Error message */}
      {status === 'error' && errorMessage && (
        <p className="text-sm text-destructive">{errorMessage}</p>
      )}
    </form>
  )
}
