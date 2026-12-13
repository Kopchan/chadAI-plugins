import { ModelsDevIndex } from "../models-dev.js"
import { normalizeModels, splitCatalog } from "../normalize.js"
import type { NormalizedCatalog } from "../types.js"
import {
  BUILTIN_CHAD_MODELS_FETCHED_AT,
  BUILTIN_MODELS_DEV_CATALOG,
  BUILTIN_MODELS_DEV_FETCHED_AT,
  FALLBACK_CHAD_MODELS,
} from "./index.js"

let cached: NormalizedCatalog | undefined

/**
 * Build a catalog synchronously from bundled data.
 *
 * Harness lifecycle hooks are often synchronous (DSH's `apply`, for example),
 * while the real catalog fetch is async. This gives those hooks a usable
 * initial list that is replaced as soon as the network load completes.
 */
export function createFallbackCatalog(): NormalizedCatalog {
  if (cached) return cached
  const index = new ModelsDevIndex(BUILTIN_MODELS_DEV_CATALOG)
  const models = normalizeModels(FALLBACK_CHAD_MODELS, index)
  cached = splitCatalog(models, {
    fetchedAt: BUILTIN_CHAD_MODELS_FETCHED_AT,
    modelsSource: "builtin",
    modelsDevSource: "builtin",
    modelsDevFetchedAt: BUILTIN_MODELS_DEV_FETCHED_AT,
    warnings: ["Using bundled catalog data"],
  })
  return cached
}