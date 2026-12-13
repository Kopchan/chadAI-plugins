import { CACHE_NAMES, MemoryCache, resolveCachePolicy, type DiskCache } from "./cache.js"
import { DEFAULT_MODELS_DEV_URL, LAB_PROVIDER_ALIASES, PROVIDER_PRIORITY } from "./constants.js"
import { BUILTIN_MODELS_DEV_CATALOG } from "./fallback/index.js"
import { fetchJson } from "./http.js"
import type {
  ChadAIConfig,
  ModelsDevCatalog,
  ModelsDevMatch,
  ModelsDevModel,
  ModelsDevProvider,
  NormalizedModelType,
} from "./types.js"
import { errorMessage, modelAliases, normalizeKey, stripProviderPrefix } from "./utils.js"

export interface ModelsDevLoadResult {
  catalog: ModelsDevCatalog
  source: "network" | "cache" | "stale-cache" | "package" | "builtin" | "none"
  fetchedAt?: number
  warnings: string[]
}

interface IndexEntry {
  providerID: string
  modelID: string
  model: ModelsDevModel
  key: string
  canonicalKey?: string
  providerBonus: number
}

/** Searchable index over every provider/model pair in a models.dev catalog. */
export class ModelsDevIndex {
  private readonly byKey = new Map<string, IndexEntry[]>()
  private readonly entries: IndexEntry[] = []
  private readonly catalog: ModelsDevCatalog
  readonly size: number

  constructor(catalog: ModelsDevCatalog) {
    this.catalog = catalog
    for (const [providerID, provider] of Object.entries(catalog)) {
      if (!provider || typeof provider !== "object" || !provider.models) continue
      this.addProvider(providerID, provider)
    }
    this.size = this.entries.length
  }

  /** Retrieve the full metadata object for a previously returned match. */
  metadataFor(match: ModelsDevMatch): ModelsDevModel | undefined {
    return this.catalog[match.providerID]?.models?.[match.modelID]
  }

  private addProvider(providerID: string, provider: ModelsDevProvider): void {
    const providerBonus = PROVIDER_PRIORITY[providerID] ?? 10
    for (const [modelKey, model] of Object.entries(provider.models)) {
      if (!model || typeof model !== "object") continue
      const id = typeof model.id === "string" && model.id ? model.id : modelKey
      const key = normalizeKey(id)
      const canonicalKey = model.canonical_model_id ? normalizeKey(model.canonical_model_id) : undefined
      const entry: IndexEntry = {
        providerID,
        modelID: id,
        model,
        key,
        ...(canonicalKey ? { canonicalKey } : {}),
        providerBonus,
      }
      this.entries.push(entry)
      for (const candidate of new Set([key, canonicalKey].filter((value): value is string => Boolean(value)))) {
        const bucket = this.byKey.get(candidate)
        if (bucket) bucket.push(entry)
        else this.byKey.set(candidate, [entry])
      }
    }
  }

  /**
   * Find the best models.dev entry for one upstream id.
   *
   * Matching is deliberately prefix- and suffix-insensitive: the gateway may
   * expose `claude-4.5-opus` while models.dev calls it
   * `anthropic/claude-opus-4-5`.
   */
  match(id: string, ownedBy?: string): ModelsDevMatch | undefined {
    const aliases = new Set(modelAliases(id))
    const baseline = normalizeKey(stripProviderPrefix(id))
    const labProviders = ownedBy ? LAB_PROVIDER_ALIASES[ownedBy.toLowerCase()] : undefined
    const candidates = new Set<IndexEntry>()

    for (const alias of aliases) {
      for (const entry of this.byKey.get(alias) ?? []) candidates.add(entry)
    }
    // A canonical id on an unrelated aggregator entry can be the only place a
    // model is described, so also consider entries whose canonical key matches
    // the baseline exactly.
    if (candidates.size === 0) {
      for (const entry of this.byKey.get(baseline) ?? []) candidates.add(entry)
    }
    if (candidates.size === 0) return undefined

    let best: { entry: IndexEntry; score: number } | undefined

    for (const entry of candidates) {
      let score = 0
      if (entry.key === baseline) score += 200
      if (aliases.has(entry.key)) score += 150
      if (entry.canonicalKey && aliases.has(entry.canonicalKey)) score += 100
      if (entry.canonicalKey === baseline) score += 60
      score += entry.providerBonus
      if (labProviders?.includes(entry.providerID)) score += 70
      if (!entry.model.type || entry.model.type === "chat") score += 5
      if (entry.model.canonical_model_id) score += 5

      if (!best || score > best.score) best = { entry, score }
    }

    if (!best || best.score < 100) return undefined

    return {
      providerID: best.entry.providerID,
      modelID: best.entry.modelID,
      ...(best.entry.model.canonical_model_id
        ? { canonicalModelID: best.entry.model.canonical_model_id }
        : {}),
      score: best.score,
    }
  }
}

/** Validate and narrow an arbitrary JSON value to a models.dev catalog. */
function asCatalog(value: unknown): ModelsDevCatalog | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const catalog = value as Record<string, unknown>
  // A models.dev response always has provider-shaped values. Accept the
  // package snapshot shape too, which exports `{ providers }` when called
  // through the default export.
  const candidate =
    catalog.providers && typeof catalog.providers === "object"
      ? (catalog.providers as Record<string, unknown>)
      : catalog
  const result: ModelsDevCatalog = {}
  for (const [id, provider] of Object.entries(candidate)) {
    if (!provider || typeof provider !== "object") continue
    const typed = provider as Partial<ModelsDevProvider>
    if (!typed.models || typeof typed.models !== "object") continue
    result[id] = {
      ...(typed as ModelsDevProvider),
      id: typeof typed.id === "string" ? typed.id : id,
      models: typed.models,
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/** Try the official offline snapshot package, if installed. */
async function loadPackageSnapshot(): Promise<ModelsDevCatalog | undefined> {
  try {
    const moduleName = "@opencode-ai/models/snapshot"
    const snapshot = (await import(moduleName)) as unknown
    if (!snapshot || typeof snapshot !== "object") return undefined
    const record = snapshot as Record<string, unknown>
    return asCatalog(record.providers ?? record.default ?? snapshot)
  } catch {
    return undefined
  }
}

/**
 * Load models.dev metadata with a four-level fallback chain:
 * network -> fresh disk cache -> stale disk cache -> bundled/package snapshot.
 * It never throws for network or disk failures.
 */
export async function loadModelsDev(
  config: ChadAIConfig,
  disk: DiskCache,
  memory: MemoryCache<ModelsDevCatalog>,
  now = Date.now(),
): Promise<ModelsDevLoadResult> {
  const warnings: string[] = []
  const { modelsDevTtlMs } = resolveCachePolicy(config)
  const url = config.modelsDevURL?.trim() || DEFAULT_MODELS_DEV_URL
  const memoryKey = `models-dev:${url}`
  const force = config.forceRefresh === true

  const inMemory = force ? undefined : memory.get(memoryKey, modelsDevTtlMs, now)
  if (inMemory?.fresh) {
    return {
      catalog: inMemory.data,
      source: "cache",
      fetchedAt: inMemory.fetchedAt,
      warnings,
    }
  }

  const onDisk = await disk.read<ModelsDevCatalog>(CACHE_NAMES.modelsDev, modelsDevTtlMs, now)
  if (onDisk?.fresh && !force) {
    memory.set(memoryKey, onDisk.data, onDisk.fetchedAt)
    return {
      catalog: onDisk.data,
      source: "cache",
      fetchedAt: onDisk.fetchedAt,
      warnings,
    }
  }

  if (!config.offline) {
    try {
      const payload = await fetchJson<unknown>({
        url,
        timeoutMs: config.timeoutMs,
        ...(config.fetch ? { fetch: config.fetch } : {}),
      })
      const catalog = asCatalog(payload)
      if (!catalog) throw new Error("models.dev response has no providers")
      memory.set(memoryKey, catalog, now)
      await disk.write(CACHE_NAMES.modelsDev, catalog, now)
      return { catalog, source: "network", fetchedAt: now, warnings }
    } catch (error) {
      warnings.push(`models.dev unavailable: ${errorMessage(error)}`)
    }
  }

  if (onDisk) {
    memory.set(memoryKey, onDisk.data, onDisk.fetchedAt)
    warnings.push(`Using stale models.dev cache (${Math.round(onDisk.ageMs / 60_000)} min old)`)
    return {
      catalog: onDisk.data,
      source: "stale-cache",
      fetchedAt: onDisk.fetchedAt,
      warnings,
    }
  }

  if (config.useModelsDevPackage !== false) {
    const packaged = await loadPackageSnapshot()
    if (packaged) {
      warnings.push("Using @opencode-ai/models offline snapshot")
      return { catalog: packaged, source: "package", warnings }
    }
  }

  warnings.push("Using the built-in models.dev subset")
  return {
    catalog: BUILTIN_MODELS_DEV_CATALOG,
    source: "builtin",
    warnings,
  }
}

/** Narrow a models.dev type string to the normalized type used by harnesses. */
export function normalizeModelType(value: unknown): NormalizedModelType {
  switch (value) {
    case "chat":
    case "embedding":
    case "transcription":
    case "image":
    case "video":
    case "speech":
    case "reranking":
    case "decision":
    case "realtime":
      return value
    default:
      return "chat"
  }
}