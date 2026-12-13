/**
 * Public and internal types for the chad AI catalog client.
 *
 * The keeper type is {@link NormalizedModel}: every harness adapter maps this
 * one shape to its own configuration format. New adapters should not need to
 * know anything about `/v1/models` or models.dev.
 */

/** Media kinds understood by models.dev and the OpenCode configuration format. */
export type ModelModality = "text" | "image" | "audio" | "video" | "pdf"

/** Broad model purpose. Harnesses that can only chat should filter to `chat`. */
export type NormalizedModelType =
  | "chat"
  | "embedding"
  | "transcription"
  | "image"
  | "video"
  | "speech"
  | "reranking"
  | "decision"
  | "realtime"

/** A price as it may arrive from an OpenAI-compatible aggregator. */
export type PriceValue = string | number | null | undefined

/**
 * OpenRouter-compatible price block. All values are expected to be **per
 * token** in USD, as documented by OpenRouter. The normalizer multiplies them
 * by one million to match the cost-per-million convention used by harnesses.
 */
export interface RawOpenRouterPricing {
  prompt?: PriceValue
  completion?: PriceValue
  request?: PriceValue
  image?: PriceValue
  audio?: PriceValue
  web_search?: PriceValue
  reasoning?: PriceValue
  input?: PriceValue
  output?: PriceValue
  cache_read?: PriceValue
  cache_write?: PriceValue
  [key: string]: PriceValue
}

/** OpenRouter-compatible architecture descriptor. */
export interface RawArchitecture {
  modality?: string
  input_modalities?: string[]
  output_modalities?: string[]
  tokenizer?: string
  instruct_type?: string | null
  [key: string]: unknown
}

/** OpenRouter-compatible top-provider descriptor. */
export interface RawTopProvider {
  context_length?: number | null
  max_completion_tokens?: number | null
  is_moderated?: boolean
  [key: string]: unknown
}

/**
 * One model exactly as returned by `GET {baseURL}/models`.
 *
 * The endpoint currently mixes chad AI's legacy per-million price fields with
 * optional OpenRouter-style metadata, which is why all of them are accepted.
 */
export interface RawModel {
  id: string
  object?: string
  created?: number
  owned_by?: string
  is_old_model?: boolean
  name?: string
  description?: string
  context_length?: number | null
  pricing?: RawOpenRouterPricing | null
  architecture?: RawArchitecture | null
  top_provider?: RawTopProvider | null
  supported_parameters?: string[] | null

  /** Legacy chad AI fields. Prices are already per one million tokens. */
  input_cost_per_million_tokens?: PriceValue
  output_cost_per_million_tokens?: PriceValue
  cached_cost_per_million_tokens?: PriceValue
  cost_per_minute_rub?: PriceValue

  [key: string]: unknown
}

/** Envelope returned by `GET {baseURL}/models`. */
export interface RawModelsResponse {
  object?: string
  data?: RawModel[]
  /** Some gateways wrap the list one level deeper. */
  models?: RawModel[]
  [key: string]: unknown
}

/** models.dev model cost, USD per one million tokens. */
export interface ModelsDevCost {
  input?: number
  output?: number
  reasoning?: number
  cache_read?: number
  cache_write?: number
  input_audio?: number
  output_audio?: number
  [key: string]: unknown
}

/** models.dev token limits. */
export interface ModelsDevLimit {
  context?: number
  input?: number
  output?: number
  [key: string]: unknown
}

/** One reasoning control advertised by models.dev. */
export interface ModelsDevReasoningOption {
  type?: "toggle" | "effort" | "budget_tokens" | string
  values?: Array<string | null>
  min?: number
  max?: number
}

/** A model object from https://models.dev/api.json. */
export interface ModelsDevModel {
  id: string
  reasoning_options?: ModelsDevReasoningOption[]
  type?: NormalizedModelType | string
  name?: string
  description?: string
  family?: string
  attachment?: boolean
  reasoning?: boolean
  tool_call?: boolean
  structured_output?: boolean
  temperature?: boolean
  knowledge?: string
  release_date?: string
  last_updated?: string
  modalities?: {
    input?: string[]
    output?: string[]
  }
  limit?: ModelsDevLimit
  cost?: ModelsDevCost
  canonical_model_id?: string
  [key: string]: unknown
}

/** A provider object from https://models.dev/api.json. */
export interface ModelsDevProvider {
  id: string
  name?: string
  npm?: string
  api?: string
  env?: string[]
  doc?: string
  models: Record<string, ModelsDevModel>
  [key: string]: unknown
}

/** Provider map served by `https://models.dev/api.json`. */
export type ModelsDevCatalog = Record<string, ModelsDevProvider>

/** Normalized prices. Units are the same as the source values, per 1M tokens. */
export interface NormalizedCost {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  reasoning: number
  /** chad AI's legacy per-minute estimate, when supplied. */
  perMinuteRub?: number
}

/** Capability flags consumed by every harness adapter. */
export interface NormalizedCapabilities {
  reasoning: boolean
  toolCall: boolean
  attachment: boolean
  temperature: boolean
  structuredOutput: boolean
}

/** Modalities accepted and produced by the model. */
export interface NormalizedModalities {
  input: ModelModality[]
  output: ModelModality[]
}

/** Provenance of each field group, useful in diagnostics and tests. */
export interface NormalizedSources {
  model: "chadai" | "fallback"
  metadata: "chadai" | "models.dev" | "builtin" | "none"
  pricing: "chadai-pricing" | "chadai-legacy" | "models.dev" | "default"
}

/** models.dev identity that matched this model, when one did. */
export interface ModelsDevMatch {
  providerID: string
  modelID: string
  canonicalModelID?: string
  score: number
}

/**
 * The single internal model shape this monorepo normalizes to.
 *
 * Harness adapters only need to map `NormalizedModel` to their target format.
 */
export interface NormalizedModel {
  id: string
  name: string
  description?: string
  ownedBy?: string
  /** Human-readable company label derived from `owned_by`. */
  vendor?: string
  created: number
  isOld: boolean
  type: NormalizedModelType
  limit: {
    context: number
    input?: number
    output: number
  }
  cost: NormalizedCost
  capabilities: NormalizedCapabilities
  modalities: NormalizedModalities
  supportedParameters: string[]
  architecture?: RawArchitecture
  topProvider?: RawTopProvider
  /** Raw upstream record, retained for adapters that need a vendor field. */
  raw: RawModel
  metadata?: ModelsDevModel
  modelsDev?: ModelsDevMatch
  sources: NormalizedSources
}

/** Metadata about one catalog load. */
export interface CatalogMeta {
  fetchedAt: number
  modelsSource: "network" | "cache" | "stale-cache" | "builtin"
  modelsDevSource: "network" | "cache" | "stale-cache" | "package" | "builtin" | "none"
  modelsDevFetchedAt?: number
  modelsCount: number
  activeCount: number
  legacyCount: number
  warnings: string[]
}

/** Result of a catalog load. */
export interface NormalizedCatalog {
  active: NormalizedModel[]
  legacy: NormalizedModel[]
  all: NormalizedModel[]
  meta: CatalogMeta
}

/** Minimal fetch signature, injectable for tests and non-standard runtimes. */
export type FetchLike = typeof globalThis.fetch

/** Cache location and freshness policy. */
export interface ChadAICacheOptions {
  /** Cache directory. Defaults to the platform cache directory. */
  cacheDir?: string
  /** TTL of the `/models` response. Default: 5 minutes. */
  modelsTtlMs?: number
  /** TTL of the models.dev catalog. Default: 24 hours. */
  modelsDevTtlMs?: number
  /** Set to false to bypass the disk cache entirely. */
  persist?: boolean
}

/** Configuration shared by the core client and all harness adapters. */
export interface ChadAIConfig extends ChadAICacheOptions {
  /**
   * Base URL of the OpenAI-compatible API. The default is
   * `https://chadgpt.ru/api/v1`; the client appends `/models`.
   */
  baseURL?: string
  /** Full models URL override, takes precedence over `baseURL`. */
  modelsURL?: string
  /** API token. Defaults to `CHADAI_API_KEY` from the environment. */
  apiKey?: string
  /** Extra headers sent to the chad AI endpoint. */
  headers?: Record<string, string>
  /** Request timeout. Default: 30 seconds. */
  timeoutMs?: number
  /** models.dev catalog URL. Default: `https://models.dev/api.json`. */
  modelsDevURL?: string
  /** Disable all network access and use caches/built-ins only. */
  offline?: boolean
  /** Force a network refresh even when the cache is fresh. */
  forceRefresh?: boolean
  /** Use `@opencode-ai/models/snapshot` as an offline models.dev fallback. */
  useModelsDevPackage?: boolean
  /** Multiplier applied to all prices after normalization. Default: 1. */
  costMultiplier?: number
  /** Custom fetch implementation. */
  fetch?: FetchLike
}

/** Options for one catalog load. */
export interface LoadCatalogOptions {
  forceRefresh?: boolean
  /** Signal used to cancel the network phase. */
  signal?: AbortSignal
}

/** Options controlling which collections an adapter receives. */
export interface AdapterSelectionOptions {
  /** Include the legacy provider. Default: true. */
  showLegacy?: boolean
  /** Include non-chat models. Default: false for harness adapters. */
  includeNonChat?: boolean
}