import { homedir } from "node:os"
import { join } from "node:path"
import { API_KEY_ENV, BASE_URL_ENV, CACHE_DIR_ENV, DEFAULT_BASE_URL } from "./constants.js"
import type { ChadAIConfig, PriceValue } from "./types.js"

/** Parse a numeric price/limit from a number or numeric string. */
export function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed || trimmed === "null" || trimmed === "undefined") return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

/** Parse a price expressed per token into a price per one million tokens. */
export function perTokenToPerMillion(value: PriceValue): number | undefined {
  const parsed = toFiniteNumber(value)
  if (parsed === undefined) return undefined
  return parsed * 1_000_000
}

/** Parse a price that is already expressed per one million tokens. */
export function perMillion(value: PriceValue): number | undefined {
  return toFiniteNumber(value)
}

/** Round to a sane precision, avoiding floating-point noise in configs. */
export function roundPrice(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

/** Join a base URL and a path without introducing a double slash. */
export function joinURL(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`
}

/** Normalize an id for prefix-insensitive comparison. */
export function normalizeKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^[a-z0-9_.-]+\//i, "")
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/\./g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
}

/** Remove a single provider/lab prefix such as `openai/`. */
export function stripProviderPrefix(value: string): string {
  return value.replace(/^[a-z0-9_.-]+\//i, "")
}

/**
 * Generate the aliases under which one model id may be known by models.dev.
 *
 * Handles lab prefixes (`openai/gpt-6.3-astra`), hosting suffixes
 * (`-latest`, `-thinking`, `-with-web-search`) and the version-position
 * difference used by Claude ids (`claude-4.5-opus` -> `claude-opus-4-5`).
 */
export function modelAliases(id: string, canonicalModelID?: string): string[] {
  const aliases = new Set<string>()
  const add = (value: string | undefined): void => {
    if (!value) return
    const key = normalizeKey(value)
    if (key) aliases.add(key)
  }

  const base = stripProviderPrefix(id)
  add(id)
  add(base)

  let current = base
  for (const suffix of ["-with-web-search", "-thinking-with-web-search", "-thinking", "-latest"]) {
    if (current.endsWith(suffix)) {
      current = current.slice(0, -suffix.length)
      add(current)
    }
  }
  // Some ids combine suffixes; strip once more after the first pass.
  for (const suffix of ["-with-web-search", "-thinking", "-latest"]) {
    if (current.endsWith(suffix)) {
      current = current.slice(0, -suffix.length)
      add(current)
    }
  }

  const claude = base.match(/^claude-(\d+(?:\.\d+)?)-([a-z]+)(-thinking)?$/i)
  if (claude) {
    const version = claude[1]?.replace(/\./g, "-")
    const family = claude[2]
    const thinking = claude[3] ?? ""
    if (version && family) {
      add(`claude-${family}-${version}${thinking}`)
      add(`claude-${family}-${version}`)
    }
  }

  add(canonicalModelID)
  if (canonicalModelID) add(stripProviderPrefix(canonicalModelID))

  return [...aliases]
}

/** Resolve the API key from explicit config or the environment. */
export function resolveApiKey(config: ChadAIConfig = {}): string | undefined {
  const explicit = config.apiKey?.trim()
  if (explicit) return explicit
  const fromEnv = process.env[API_KEY_ENV]?.trim()
  return fromEnv || undefined
}

/** Resolve the base URL from explicit config or the environment. */
export function resolveBaseURL(config: ChadAIConfig = {}): string {
  return config.baseURL?.trim() || process.env[BASE_URL_ENV]?.trim() || DEFAULT_BASE_URL
}

/** Resolve the cache directory, creating a platform-appropriate default. */
export function resolveCacheDir(config: ChadAIConfig = {}): string {
  const explicit = config.cacheDir?.trim() || process.env[CACHE_DIR_ENV]?.trim()
  if (explicit) return expandHome(explicit)
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA
    if (local) return join(local, "chadai", "cache")
  }
  const xdg = process.env.XDG_CACHE_HOME
  if (xdg) return join(xdg, "chadai")
  return join(homedir(), ".cache", "chadai")
}

/** Expand a leading `~` to the user's home directory. */
export function expandHome(value: string): string {
  if (value === "~") return homedir()
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return join(homedir(), value.slice(2))
  }
  return value
}

/** Best-effort human-readable error message. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Convert an unknown array of modality strings into the supported subset. */
export function uniqueModalities(values: readonly unknown[] | undefined): string[] {
  if (!values) return []
  return [...new Set(values.filter((value): value is string => typeof value === "string"))]
}

/** A timestamp helper that tests can stub through the `now` parameter. */
export function timestamp(now?: number): number {
  return now ?? Date.now()
}