import { CACHE_NAMES, MemoryCache, resolveCachePolicy, type DiskCache } from "./cache.js"
import { DEFAULT_BASE_URL } from "./constants.js"
import { BUILTIN_CHAD_MODELS_FETCHED_AT, FALLBACK_CHAD_MODELS } from "./fallback/index.js"
import { fetchJson } from "./http.js"
import type { ChadAIConfig, RawModel, RawModelsResponse } from "./types.js"
import { errorMessage, joinURL, resolveApiKey, resolveBaseURL } from "./utils.js"

export interface RawModelsLoadResult {
  models: RawModel[]
  source: "network" | "cache" | "stale-cache" | "builtin"
  fetchedAt: number
  warnings: string[]
}

/** Resolve the URL the client should call. */
export function modelsURL(config: ChadAIConfig = {}): string {
  const explicit = config.modelsURL?.trim()
  if (explicit) return explicit
  const base = resolveBaseURL(config) || DEFAULT_BASE_URL
  return joinURL(base, "models")
}

/** Accept both `{ data: [...] }` and a bare array for permissive gateways. */
function extractModels(payload: unknown): RawModel[] {
  if (Array.isArray(payload)) {
    return payload.filter((item): item is RawModel => Boolean(item) && typeof item === "object" && typeof (item as RawModel).id === "string")
  }
  if (!payload || typeof payload !== "object") return []
  const response = payload as RawModelsResponse
  const list = Array.isArray(response.data)
    ? response.data
    : Array.isArray(response.models)
      ? response.models
      : []
  return list.filter(
    (item): item is RawModel =>
      Boolean(item) && typeof item === "object" && typeof (item as RawModel).id === "string",
  )
}

/**
 * Load the raw `/models` list. Network failures fall back to fresh cache,
 * stale cache, then the bundled snapshot of the current chad AI catalog.
 */
export async function loadRawModels(
  config: ChadAIConfig,
  disk: DiskCache,
  memory: MemoryCache<RawModel[]>,
  now = Date.now(),
): Promise<RawModelsLoadResult> {
  const warnings: string[] = []
  const { modelsTtlMs } = resolveCachePolicy(config)
  const url = modelsURL(config)
  const memoryKey = `models:${url}`

  const force = config.forceRefresh === true
  const fromMemory = force ? undefined : memory.get(memoryKey, modelsTtlMs, now)
  if (fromMemory?.fresh) {
    return {
      models: fromMemory.data,
      source: "cache",
      fetchedAt: fromMemory.fetchedAt,
      warnings,
    }
  }

  const onDisk = await disk.read<RawModel[]>(CACHE_NAMES.models, modelsTtlMs, now)
  if (onDisk?.fresh && !force) {
    memory.set(memoryKey, onDisk.data, onDisk.fetchedAt)
    return {
      models: onDisk.data,
      source: "cache",
      fetchedAt: onDisk.fetchedAt,
      warnings,
    }
  }

  if (!config.offline) {
    const apiKey = resolveApiKey(config)
    const headers: Record<string, string> = {
      accept: "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      ...config.headers,
    }

    try {
      const payload = await fetchJson<unknown>({
        url,
        headers,
        timeoutMs: config.timeoutMs,
        ...(config.fetch ? { fetch: config.fetch } : {}),
      })
      const models = extractModels(payload)
      if (models.length === 0) throw new Error("the models endpoint returned an empty list")
      memory.set(memoryKey, models, now)
      await disk.write(CACHE_NAMES.models, models, now)
      return { models, source: "network", fetchedAt: now, warnings }
    } catch (error) {
      warnings.push(`chad AI /models unavailable: ${errorMessage(error)}`)
    }
  }

  if (onDisk) {
    memory.set(memoryKey, onDisk.data, onDisk.fetchedAt)
    warnings.push(`Using stale chad AI model cache (${Math.round(onDisk.ageMs / 60_000)} min old)`)
    return {
      models: onDisk.data,
      source: "stale-cache",
      fetchedAt: onDisk.fetchedAt,
      warnings,
    }
  }

  warnings.push("Using the built-in chad AI model list")
  return {
    models: FALLBACK_CHAD_MODELS,
    source: "builtin",
    fetchedAt: BUILTIN_CHAD_MODELS_FETCHED_AT,
    warnings,
  }
}