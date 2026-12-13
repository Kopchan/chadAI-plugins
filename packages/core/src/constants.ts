/** Default OpenAI-compatible base URL for chad AI. */
export const DEFAULT_BASE_URL = "https://chadgpt.ru/api/v1"

/** Public page where a user can obtain an API key. */
export const KEY_PAGE_URL = "https://chadgpt.ru/profile/public-api"

/**
 * Public site root used as a cheap authenticated gate during setup.
 *
 * Deliberately separate from {@link KEY_PAGE_URL}: the profile page answers
 * `401` to API keys, while the site root accepts them.
 */
export const VERIFY_URL = "https://chadgpt.ru"

/** Default models.dev catalog endpoint. */
export const DEFAULT_MODELS_DEV_URL = "https://models.dev/api.json"

/** Default cache TTL for the upstream `/models` list. */
export const DEFAULT_MODELS_TTL_MS = 5 * 60 * 1000

/** Default cache TTL for the models.dev catalog. */
export const DEFAULT_MODELS_DEV_TTL_MS = 24 * 60 * 60 * 1000

/** Default network timeout. */
export const DEFAULT_TIMEOUT_MS = 30_000

/** Environment variable read when no API key is passed explicitly. */
export const API_KEY_ENV = "CHADAI_API_KEY"

/** Environment variable for overriding the base URL. */
export const BASE_URL_ENV = "CHADAI_BASE_URL"

/** Environment variable for overriding the cache directory. */
export const CACHE_DIR_ENV = "CHADAI_CACHE_DIR"

/** Last-resort defaults, intentionally conservative. */
export const DEFAULT_LIMITS = {
  context: 128_000,
  output: 8_192,
} as const

export const CACHE_VERSION = 1

/**
 * Which models.dev providers belong to which upstream `owned_by` label.
 * Used only for scoring matches; never required for a match to succeed.
 */
export const LAB_PROVIDER_ALIASES: Record<string, readonly string[]> = {
  openai: ["openai", "azure", "azure-cognitive-services"],
  gemini: ["google", "google-vertex", "google-ai-ultra"],
  google: ["google", "google-vertex", "google-ai-ultra"],
  claude: ["anthropic", "google-vertex-anthropic", "amazon-bedrock"],
  anthropic: ["anthropic", "google-vertex-anthropic", "amazon-bedrock"],
  deepseek: ["deepseek", "opencode", "openrouter"],
  glm: ["zhipuai", "z-ai", "zai", "opencode"],
  zhipuai: ["zhipuai", "z-ai", "zai", "opencode"],
  moonshot: ["moonshotai", "moonshotai-cn", "opencode"],
  kimi: ["moonshotai", "moonshotai-cn", "opencode"],
  qwen: ["alibaba", "qwen", "qwen-token-plan", "opencode"],
  minimax: ["minimax", "minimax-cn", "opencode"],
  amazon: ["amazon-bedrock", "amazon"],
  grok: ["xai", "x-ai", "opencode", "openrouter"],
  xai: ["xai", "x-ai", "opencode", "openrouter"],
}

/**
 * Provider preference when several models.dev entries describe the same model.
 * Higher wins. Lab-owned catalogs come before aggregators because they carry
 * canonical limits and capability metadata.
 */
export const PROVIDER_PRIORITY: Record<string, number> = {
  openai: 60,
  anthropic: 60,
  google: 60,
  xai: 60,
  deepseek: 60,
  zhipuai: 60,
  moonshotai: 60,
  alibaba: 60,
  minimax: 60,
  "amazon-bedrock": 50,
  opencode: 40,
  openrouter: 30,
  vercel: 20,
}

/** Suffixes stripped while generating id aliases. */
export const ID_SUFFIXES = [
  "-with-web-search",
  "-thinking-with-web-search",
  "-thinking",
  "-latest",
] as const