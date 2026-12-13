import z from "@deepseek-ai/schemastery"

/** Plain options accepted by the DSH plugin after schema defaulting. */
export interface ChadAIDshConfig {
  /** API token. Defaults to the credential reference in `apiKeyEnv`. */
  apiKey?: string
  /**
   * Credential reference (environment-variable name) resolved through the
   * harness credential service when `apiKey` is empty.
   * Default: `CHADAI_API_KEY`.
   */
  apiKeyEnv?: string
  /** OpenAI-compatible base URL. Default: `https://chadgpt.ru/api/v1`. */
  baseURL?: string
  /** Register the `chad AI (Legacy)` route. Default: false. */
  showLegacy?: boolean
  /** Include embedding/transcription models. Default: false. */
  includeNonChat?: boolean
  /** Cache directory override. */
  cacheDir?: string
  /** `/models` cache TTL in milliseconds. */
  modelsTtlMs?: number
  /** models.dev cache TTL in milliseconds. */
  modelsDevTtlMs?: number
  /** models.dev catalog URL override. */
  modelsDevURL?: string
  /** Request timeout in milliseconds. */
  timeoutMs?: number
  /** Disable network access and use caches/built-ins. */
  offline?: boolean
  /** Disable the disk cache. */
  persist?: boolean
  /** Price multiplier (for currency normalization, if desired). */
  costMultiplier?: number
  /** Active route id. Default: `chadai`. */
  activeProviderID?: string
  /** Active route display name. Default: `chad AI`. */
  activeProviderName?: string
  /** Legacy route id. Default: `chadai-legacy`. */
  legacyProviderID?: string
  /** Legacy route display name. Default: `chad AI (Legacy)`. */
  legacyProviderName?: string
}

/**
 * Schemastery schema used by the harness settings surface. Defaults are
 * deliberately conservative; nothing is required to mount the plugin.
 */
export const Config = z.object({
  apiKey: z.string().default(""),
  apiKeyEnv: z.string().default(""),
  baseURL: z.string().default(""),
  showLegacy: z.boolean().default(false),
  includeNonChat: z.boolean().default(false),
  cacheDir: z.string().default(""),
  modelsTtlMs: z.number().default(0),
  modelsDevTtlMs: z.number().default(0),
  modelsDevURL: z.string().default(""),
  timeoutMs: z.number().default(0),
  offline: z.boolean().default(false),
  persist: z.boolean().default(true),
  costMultiplier: z.number().default(1),
  activeProviderID: z.string().default("chadai"),
  activeProviderName: z.string().default("chad AI"),
  legacyProviderID: z.string().default("chadai-legacy"),
  legacyProviderName: z.string().default("chad AI (Legacy)"),
})