import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { CACHE_VERSION, DEFAULT_MODELS_DEV_TTL_MS, DEFAULT_MODELS_TTL_MS } from "./constants.js"
import type { ChadAIConfig } from "./types.js"
import { resolveCacheDir } from "./utils.js"

/** Persisted envelope for every cache entry. */
export interface CacheEnvelope<T> {
  version: number
  fetchedAt: number
  data: T
}

/** Result of reading a cache entry. */
export interface CacheReadResult<T> {
  data: T
  fetchedAt: number
  ageMs: number
  fresh: boolean
  path: string
}

/** Small in-memory cache with per-entry timestamps. */
export class MemoryCache<T> {
  private readonly entries = new Map<string, { data: T; fetchedAt: number }>()

  get(key: string, ttlMs: number, now = Date.now()): { data: T; fetchedAt: number; fresh: boolean } | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    const ageMs = now - entry.fetchedAt
    return { data: entry.data, fetchedAt: entry.fetchedAt, fresh: ageMs >= 0 && ageMs < ttlMs }
  }

  set(key: string, data: T, fetchedAt = Date.now()): void {
    this.entries.set(key, { data, fetchedAt })
  }

  delete(key: string): void {
    this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
  }
}

/** Disk cache with atomic writes and stale-read support. */
export class DiskCache {
  readonly directory: string
  private readonly enabled: boolean

  constructor(config: ChadAIConfig = {}) {
    this.directory = resolveCacheDir(config)
    this.enabled = config.persist !== false
  }

  pathFor(name: string): string {
    return join(this.directory, name)
  }

  async read<T>(name: string, ttlMs: number, now = Date.now()): Promise<CacheReadResult<T> | undefined> {
    if (!this.enabled) return undefined
    const path = this.pathFor(name)
    try {
      const raw = await readFile(path, "utf8")
      const parsed = JSON.parse(raw) as Partial<CacheEnvelope<T>>
      if (
        parsed.version !== CACHE_VERSION ||
        typeof parsed.fetchedAt !== "number" ||
        !Number.isFinite(parsed.fetchedAt) ||
        parsed.data === undefined
      ) {
        return undefined
      }
      const ageMs = now - parsed.fetchedAt
      return {
        data: parsed.data,
        fetchedAt: parsed.fetchedAt,
        ageMs,
        fresh: ageMs >= 0 && ageMs < ttlMs,
        path,
      }
    } catch {
      return undefined
    }
  }

  async write<T>(name: string, data: T, fetchedAt = Date.now()): Promise<void> {
    if (!this.enabled) return
    const path = this.pathFor(name)
    const envelope: CacheEnvelope<T> = {
      version: CACHE_VERSION,
      fetchedAt,
      data,
    }
    const temporary = join(dirname(path), `.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`)
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(temporary, `${JSON.stringify(envelope)}\n`, { encoding: "utf8", mode: 0o600 })
      await rename(temporary, path)
    } catch {
      // Caching is an optimization. A read-only filesystem must never break
      // the harness, so failures are intentionally swallowed.
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }

  async remove(name: string): Promise<void> {
    if (!this.enabled) return
    await rm(this.pathFor(name), { force: true }).catch(() => undefined)
  }
}

/** Cache key names kept in one place so adapters do not collide. */
export const CACHE_NAMES = {
  models: "chadai-models.json",
  modelsDev: "models-dev.json",
} as const

/** Resolve the TTLs once, with environment/config overrides. */
export function resolveCachePolicy(config: ChadAIConfig): {
  modelsTtlMs: number
  modelsDevTtlMs: number
} {
  const modelsTtl = Number(process.env.CHADAI_MODELS_TTL_MS)
  const metadataTtl = Number(process.env.CHADAI_METADATA_TTL_MS)
  return {
    modelsTtlMs:
      config.modelsTtlMs ??
      (Number.isFinite(modelsTtl) && modelsTtl > 0 ? modelsTtl : DEFAULT_MODELS_TTL_MS),
    modelsDevTtlMs:
      config.modelsDevTtlMs ??
      (Number.isFinite(metadataTtl) && metadataTtl > 0 ? metadataTtl : DEFAULT_MODELS_DEV_TTL_MS),
  }
}