import { buildProviderSpecs, effectiveBaseURL, resolveApiKey } from "chadai-plugin-core"
import type { ChadAIConfig, NormalizedCatalog, ProviderSpec } from "chadai-plugin-core"

/** Options accepted from `opencode.jsonc` plugin options. */
export interface OpenCodeChadAIOptions extends ChadAIConfig {
  /** Register `chad AI (Legacy)` as a second provider. Default: true. */
  showLegacy?: boolean
  /** Include embedding/transcription models. Default: false. */
  includeNonChat?: boolean
  /** Provider id for active models. Default: `chadai`. */
  providerID?: string
  /** Provider display name. Default: `chad AI`. */
  providerName?: string
  /** Provider id for legacy models. Default: `chadai-legacy`. */
  legacyProviderID?: string
  /** Legacy provider display name. Default: `chad AI (Legacy)`. */
  legacyProviderName?: string
}

/** OpenCode model entry that the config hook writes. */
export interface OpenCodeModelConfig {
  name: string
  limit: {
    context: number
    output: number
  }
  cost: {
    input: number
    output: number
    cache_read?: number
    cache_write?: number
  }
  reasoning: boolean
  tool_call: boolean
  attachment: boolean
  temperature: boolean
  modalities: {
    input: Array<"text" | "image" | "audio" | "video" | "pdf">
    output: Array<"text" | "image" | "audio" | "video" | "pdf">
  }
}

/** OpenCode provider entry that the config hook writes. */
export interface OpenCodeProviderConfig {
  name: string
  npm: string
  env?: string[]
  options?: {
    baseURL?: string
    apiKey?: string
    headers?: Record<string, string>
    [key: string]: unknown
  }
  models?: Record<string, OpenCodeModelConfig>
  [key: string]: unknown
}

/** The part of OpenCode's V1 config this plugin mutates. */
export interface MutableOpenCodeConfig {
  provider?: Record<string, OpenCodeProviderConfig>
  [key: string]: unknown
}

/** Convert one harness-neutral provider spec to OpenCode's provider shape. */
export function toOpenCodeProvider(spec: ProviderSpec): OpenCodeProviderConfig {
  const models: Record<string, OpenCodeModelConfig> = {}
  for (const model of spec.models) {
    models[model.id] = {
      name: model.name,
      limit: {
        context: model.limit.context,
        output: model.limit.output,
      },
      cost: {
        input: model.cost.input,
        output: model.cost.output,
        cache_read: model.cost.cacheRead,
        cache_write: model.cost.cacheWrite,
      },
      reasoning: model.capabilities.reasoning,
      tool_call: model.capabilities.toolCall,
      attachment: model.capabilities.attachment,
      temperature: model.capabilities.temperature,
      modalities: {
        input: model.modalities.input,
        output: model.modalities.output,
      },
    }
  }

  return {
    name: spec.name,
    npm: "@ai-sdk/openai-compatible",
    env: ["CHADAI_API_KEY"],
    options: {
      baseURL: spec.baseURL,
      ...(spec.apiKey ? { apiKey: spec.apiKey } : {}),
      ...(spec.headers ? { headers: spec.headers } : {}),
    },
    models,
  }
}

/** Build a complete `provider` fragment without touching OpenCode state. */
export function createOpenCodeProviderConfig(
  catalog: NormalizedCatalog,
  options: OpenCodeChadAIOptions = {},
): Record<string, OpenCodeProviderConfig> {
  const specs = buildProviderSpecs(catalog, {
    baseURL: effectiveBaseURL(options),
    ...(resolveApiKey(options) ? { apiKey: resolveApiKey(options) } : {}),
    showLegacy: options.showLegacy ?? true,
    includeNonChat: options.includeNonChat ?? false,
    activeProviderID: options.providerID,
    activeProviderName: options.providerName,
    legacyProviderID: options.legacyProviderID,
    legacyProviderName: options.legacyProviderName,
  })

  const result: Record<string, OpenCodeProviderConfig> = {}
  for (const spec of specs) result[spec.id] = toOpenCodeProvider(spec)
  return result
}

/**
 * Merge generated providers into an existing OpenCode config.
 *
 * User entries win field by field: this plugin adds the catalog but never
 * overwrites an explicit model override or a hand-tuned provider option.
 */
export function applyOpenCodeConfig(
  target: MutableOpenCodeConfig,
  generated: Record<string, OpenCodeProviderConfig>,
): MutableOpenCodeConfig {
  const existingProviders = target.provider ?? {}
  const next: Record<string, OpenCodeProviderConfig> = { ...existingProviders }

  for (const [id, provider] of Object.entries(generated)) {
    const existing = existingProviders[id]
    next[id] = {
      ...provider,
      ...existing,
      options: {
        ...provider.options,
        ...existing?.options,
      },
      models: {
        ...provider.models,
        ...existing?.models,
      },
    }
  }

  target.provider = next
  return target
}

/** Expand OpenCode's `{env:NAME}` template syntax in plugin options. */
function expandEnv(value: string): string {
  return value.replace(/\{env:([A-Z0-9_]+)\}/gi, (_match, name: string) => process.env[name] ?? "")
}

/** Narrow plugin options coming from JSON to the typed configuration. */
export function parseOpenCodeOptions(raw: Record<string, unknown> | undefined): OpenCodeChadAIOptions {
  if (!raw) return {}
  const options: OpenCodeChadAIOptions = {}
  const string = (key: keyof OpenCodeChadAIOptions): string | undefined =>
    typeof raw[key] === "string" ? expandEnv(raw[key] as string) : undefined
  const boolean = (key: keyof OpenCodeChadAIOptions): boolean | undefined =>
    typeof raw[key] === "boolean" ? (raw[key] as boolean) : undefined
  const number = (key: keyof OpenCodeChadAIOptions): number | undefined =>
    typeof raw[key] === "number" && Number.isFinite(raw[key]) ? (raw[key] as number) : undefined

  const baseURL = string("baseURL")
  if (baseURL) options.baseURL = baseURL
  const modelsURL = string("modelsURL")
  if (modelsURL) options.modelsURL = modelsURL
  const apiKey = string("apiKey")
  if (apiKey) options.apiKey = apiKey
  const cacheDir = string("cacheDir")
  if (cacheDir) options.cacheDir = cacheDir
  const modelsDevURL = string("modelsDevURL")
  if (modelsDevURL) options.modelsDevURL = modelsDevURL
  const providerID = string("providerID")
  if (providerID) options.providerID = providerID
  const providerName = string("providerName")
  if (providerName) options.providerName = providerName
  const legacyProviderID = string("legacyProviderID")
  if (legacyProviderID) options.legacyProviderID = legacyProviderID
  const legacyProviderName = string("legacyProviderName")
  if (legacyProviderName) options.legacyProviderName = legacyProviderName

  const booleanKeys = [
    "showLegacy",
    "includeNonChat",
    "offline",
    "forceRefresh",
    "persist",
    "useModelsDevPackage",
  ] as const
  for (const key of booleanKeys) {
    const value = boolean(key)
    if (value !== undefined) options[key] = value
  }
  const numberKeys = ["modelsTtlMs", "modelsDevTtlMs", "timeoutMs", "costMultiplier"] as const
  for (const key of numberKeys) {
    const value = number(key)
    if (value !== undefined) options[key] = value
  }

  if (raw.headers && typeof raw.headers === "object" && !Array.isArray(raw.headers)) {
    options.headers = Object.fromEntries(
      Object.entries(raw.headers as Record<string, unknown>)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .map(([key, value]) => [key, expandEnv(value)]),
    )
  }

  return options
}