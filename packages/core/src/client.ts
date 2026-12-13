import { DiskCache, MemoryCache } from "./cache.js"
import { BUILTIN_MODELS_DEV_FETCHED_AT } from "./fallback/index.js"
import { loadModelsDev, ModelsDevIndex } from "./models-dev.js"
import { loadRawModels } from "./models.js"
import { normalizeModels, splitCatalog } from "./normalize.js"
import type {
  CatalogMeta,
  ChadAIConfig,
  LoadCatalogOptions,
  ModelsDevCatalog,
  NormalizedCatalog,
  RawModel,
} from "./types.js"

type CatalogMetaBase = Omit<CatalogMeta, "modelsCount" | "activeCount" | "legacyCount">

/**
 * Stateful catalog client. One instance keeps the in-memory caches warm:
 * harness plugins usually create one client per process.
 */
export class ChadAICatalogClient {
  private readonly config: ChadAIConfig
  private readonly disk: DiskCache
  private readonly memoryModels = new MemoryCache<RawModel[]>()
  private readonly memoryModelsDev = new MemoryCache<ModelsDevCatalog>()
  private readonly rawRun: Map<string, Promise<NormalizedCatalog>> = new Map()
  private lastCatalog?: NormalizedCatalog

  constructor(config: ChadAIConfig = {}) {
    this.config = { ...config }
    this.disk = new DiskCache(this.config)
  }

  /** Last successfully loaded catalog, if any. */
  get catalog(): NormalizedCatalog | undefined {
    return this.lastCatalog
  }

  /** Force the next load to go to the network. */
  invalidate(): void {
    this.memoryModels.clear()
    this.memoryModelsDev.clear()
    this.lastCatalog = undefined
  }

  /** Load both sources and normalize the result. Never throws for outages. */
  async load(options: LoadCatalogOptions = {}): Promise<NormalizedCatalog> {
    const effective: ChadAIConfig = {
      ...this.config,
      ...(options.forceRefresh ? { forceRefresh: true } : {}),
    }
    const key = JSON.stringify({
      force: effective.forceRefresh === true,
      base: effective.baseURL,
      modelsURL: effective.modelsURL,
      modelsDevURL: effective.modelsDevURL,
      offline: effective.offline === true,
      multiplier: effective.costMultiplier,
    })
    const existing = this.rawRun.get(key)
    if (existing) return existing

    const run = this.loadUncached(effective)
    this.rawRun.set(key, run)
    try {
      const catalog = await run
      this.lastCatalog = catalog
      return catalog
    } finally {
      this.rawRun.delete(key)
    }
  }

  private async loadUncached(config: ChadAIConfig): Promise<NormalizedCatalog> {
    const warnings: string[] = []

    const [raw, metadata] = await Promise.all([
      loadRawModels(config, this.disk, this.memoryModels),
      loadModelsDev(config, this.disk, this.memoryModelsDev),
    ])
    warnings.push(...raw.warnings, ...metadata.warnings)

    const index = new ModelsDevIndex(metadata.catalog)
    if (index.size === 0) warnings.push("models.dev metadata is empty")

    const models = normalizeModels(raw.models, index, {
      costMultiplier: config.costMultiplier ?? 1,
    })

    const meta: CatalogMetaBase = {
      fetchedAt: raw.fetchedAt,
      modelsSource: raw.source,
      modelsDevSource: metadata.source,
      ...(metadata.fetchedAt ? { modelsDevFetchedAt: metadata.fetchedAt } : {}),
      warnings,
    }
    return splitCatalog(models, meta)
  }
}

/** Create a catalog client with the given configuration. */
export function createChadAIClient(config: ChadAIConfig = {}): ChadAICatalogClient {
  return new ChadAICatalogClient(config)
}

/** One-shot convenience wrapper. */
export async function loadChadAICatalog(
  config: ChadAIConfig = {},
  options: LoadCatalogOptions = {},
): Promise<NormalizedCatalog> {
  return createChadAIClient(config).load(options)
}

/** Metadata-only result for callers that want diagnostics without a client. */
export function fallbackMeta(warnings: string[] = []): CatalogMetaBase {
  return {
    fetchedAt: BUILTIN_MODELS_DEV_FETCHED_AT,
    modelsSource: "builtin",
    modelsDevSource: "builtin",
    modelsDevFetchedAt: BUILTIN_MODELS_DEV_FETCHED_AT,
    warnings,
  }
}