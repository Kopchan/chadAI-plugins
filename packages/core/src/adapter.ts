import { createChadAIClient } from "./client.js"
import { DEFAULT_BASE_URL } from "./constants.js"
import { isChatModel } from "./normalize.js"
import type {
  AdapterSelectionOptions,
  ChadAIConfig,
  NormalizedCatalog,
  NormalizedModel,
  NormalizedModelType,
} from "./types.js"

/** Minimal common shape every harness config needs per model. */
export interface ProviderModelSpec {
  /** Upstream model id, also the map key in most harness configs. */
  id: string
  name: string
  description?: string
  type: NormalizedModelType
  deprecated: boolean
  limit: {
    context: number
    output: number
    input?: number
  }
  cost: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    reasoning: number
  }
  capabilities: NormalizedModel["capabilities"]
  modalities: NormalizedModel["modalities"]
  supportedParameters: string[]
  reasoning: {
    supported: boolean
    toggle: boolean
    efforts: string[]
  }
}

/** A provider plus its mapped models, independent of any harness syntax. */
export interface ProviderSpec {
  id: string
  name: string
  baseURL: string
  apiKey?: string
  headers?: Record<string, string>
  models: ProviderModelSpec[]
}

/** Everything an adapter mapper receives. */
export interface AdapterContext {
  config: ChadAIConfig
  selection: Required<AdapterSelectionOptions>
}

/** A reusable adapter built from one mapper. */
export interface HarnessAdapter<T> {
  readonly id: string
  load(config?: ChadAIConfig, selection?: AdapterSelectionOptions): Promise<T>
}

export type AdapterMapper<T> = (
  catalog: NormalizedCatalog,
  context: AdapterContext,
) => T | Promise<T>

/**
 * Define a harness adapter with a single mapper.
 *
 * Adding support for a new client (Cline, Roo Code, LibreChat, ...) is
 * intentionally just:
 *
 * ```ts
 * export const cline = defineHarnessAdapter("cline", (catalog) => ({
 *   models: catalog.active.map((model) => ({ id: model.id, ... })),
 * }))
 * ```
 */
export function defineHarnessAdapter<T>(id: string, mapper: AdapterMapper<T>): HarnessAdapter<T> {
  return {
    id,
    async load(config: ChadAIConfig = {}, selection: AdapterSelectionOptions = {}): Promise<T> {
      const client = createChadAIClient(config)
      const catalog = await client.load()
      return mapper(catalog, {
        config,
        selection: {
          showLegacy: selection.showLegacy ?? true,
          includeNonChat: selection.includeNonChat ?? false,
        },
      })
    },
  }
}

/** Friendly alias for {@link defineHarnessAdapter}. */
export const createHarnessAdapter = defineHarnessAdapter

/** Collect the effort names and toggle support advertised for one model. */
function reasoningSpec(model: NormalizedModel): ProviderModelSpec["reasoning"] {
  const efforts = new Set<string>()
  let toggle = false
  const thinkingVariant = /-thinking(?=$|-)/i.test(model.id)
  for (const option of model.metadata?.reasoning_options ?? []) {
    if (!option || typeof option !== "object") continue
    if (option.type === "toggle") toggle = true
    if (option.type === "effort" && Array.isArray(option.values)) {
      for (const value of option.values) {
        if (typeof value === "string" && value !== "default") efforts.add(value)
      }
    }
  }

  if (!model.capabilities.reasoning) return { supported: false, toggle: false, efforts: [] }
  if (efforts.size === 0) {
    // The gateway accepts the standard OpenAI effort spelling even when
    // models.dev only recorded a toggle. Keep the UI useful.
    for (const effort of ["low", "medium", "high"]) efforts.add(effort)
  }

  if (thinkingVariant) {
    // A `-thinking` id always reasons; "none"/"off" would contradict its name.
    efforts.delete("none")
    efforts.delete("off")
    toggle = false
  } else if (toggle) {
    efforts.add("none")
  }

  return {
    supported: true,
    toggle,
    efforts: [...efforts],
  }
}

/** Map one normalized model to the harness-neutral model spec. */
export function toProviderModelSpec(model: NormalizedModel): ProviderModelSpec {
  return {
    id: model.id,
    name: model.name,
    ...(model.description ? { description: model.description } : {}),
    type: model.type,
    deprecated: model.isOld,
    limit: {
      context: model.limit.context,
      output: model.limit.output,
      ...(model.limit.input ? { input: model.limit.input } : {}),
    },
    cost: {
      input: model.cost.input,
      output: model.cost.output,
      cacheRead: model.cost.cacheRead,
      cacheWrite: model.cost.cacheWrite,
      reasoning: model.cost.reasoning,
    },
    capabilities: model.capabilities,
    modalities: model.modalities,
    supportedParameters: model.supportedParameters,
    reasoning: reasoningSpec(model),
  }
}

export interface BuildProviderSpecsOptions extends AdapterSelectionOptions {
  baseURL: string
  apiKey?: string
  headers?: Record<string, string>
  activeProviderID?: string
  activeProviderName?: string
  legacyProviderID?: string
  legacyProviderName?: string
}

/**
 * Turn the normalized catalog into the two provider specs every current
 * harness registers: chad AI and its optional legacy sibling.
 */
export function buildProviderSpecs(
  catalog: NormalizedCatalog,
  options: BuildProviderSpecsOptions,
): ProviderSpec[] {
  const showLegacy = options.showLegacy ?? true
  const includeNonChat = options.includeNonChat ?? false

  const mapModels = (models: NormalizedModel[]): ProviderModelSpec[] =>
    models
      .filter((model) => includeNonChat || isChatModel(model))
      .map(toProviderModelSpec)

  const specs: ProviderSpec[] = [
    {
      id: options.activeProviderID ?? "chadai",
      name: options.activeProviderName ?? "chad AI",
      baseURL: options.baseURL,
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      models: mapModels(catalog.active),
    },
  ]

  if (showLegacy) {
    specs.push({
      id: options.legacyProviderID ?? "chadai-legacy",
      name: options.legacyProviderName ?? "chad AI (Legacy)",
      baseURL: options.baseURL,
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      models: mapModels(catalog.legacy),
    })
  }

  return specs
}

/** Resolve the effective base URL advertised to adapters. */
export function effectiveBaseURL(config: ChadAIConfig): string {
  return (
    config.baseURL?.trim() ||
    process.env.CHADAI_BASE_URL?.trim() ||
    DEFAULT_BASE_URL
  )
}