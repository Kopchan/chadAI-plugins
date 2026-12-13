import { DEFAULT_LIMITS } from "./constants.js"
import type { ModelsDevIndex } from "./models-dev.js"
import { normalizeModelType } from "./models-dev.js"
import type {
  CatalogMeta,
  ModelsDevModel,
  ModelModality,
  NormalizedCapabilities,
  NormalizedCatalog,
  NormalizedCost,
  NormalizedModel,
  NormalizedModelType,
  NormalizedModalities,
  NormalizedSources,
  RawArchitecture,
  RawModel,
  RawModelsResponse,
} from "./types.js"
import {
  modelAliases,
  normalizeKey,
  perMillion,
  perTokenToPerMillion,
  roundPrice,
  toFiniteNumber,
  uniqueModalities,
} from "./utils.js"

const CHAT_TYPE: NormalizedModelType = "chat"

const KNOWN_MODALITIES = new Set<ModelModality>(["text", "image", "audio", "video", "pdf"])

function normalizeModality(value: string): ModelModality | undefined {
  const lower = value.toLowerCase().trim()
  if (lower === "file") return "pdf"
  if (lower === "files") return "pdf"
  if (lower === "document") return "pdf"
  if (lower === "documents") return "pdf"
  return KNOWN_MODALITIES.has(lower as ModelModality) ? (lower as ModelModality) : undefined
}

function parseArchitectureModality(value: string | undefined): {
  input: ModelModality[]
  output: ModelModality[]
} {
  if (!value) return { input: [], output: [] }
  const [left, right] = value.split("->")
  const parseSide = (side: string | undefined): ModelModality[] =>
    uniqueModalities((side ?? "").split("+").map((item) => item.trim()))
      .map(normalizeModality)
      .filter((item): item is ModelModality => Boolean(item))
  return { input: parseSide(left), output: parseSide(right) }
}

function inferType(id: string, metadata: ModelsDevModel | undefined): NormalizedModelType {
  if (metadata?.type) return normalizeModelType(metadata.type)
  const lower = id.toLowerCase()
  if (lower.includes("embedding") || lower.includes("embed-")) return "embedding"
  if (lower.includes("transcrib") || lower.includes("whisper")) return "transcription"
  if (lower.includes("rerank")) return "reranking"
  if (lower.includes("tts") || lower.includes("speech")) return "speech"
  if (lower.includes("dall-e") || lower.includes("stable-diffusion") || lower.includes("image")) return "image"
  return CHAT_TYPE
}

function modalitiesFor(
  raw: RawModel,
  metadata: ModelsDevModel | undefined,
  type: NormalizedModelType,
): NormalizedModalities {
  const architecture = raw.architecture ?? undefined
  const fromArchitecture = parseArchitectureModality(architecture?.modality)
  const archInput = uniqueModalities(architecture?.input_modalities)
    .map(normalizeModality)
    .filter((item): item is ModelModality => Boolean(item))
  const archOutput = uniqueModalities(architecture?.output_modalities)
    .map(normalizeModality)
    .filter((item): item is ModelModality => Boolean(item))
  const metadataInput = uniqueModalities(metadata?.modalities?.input)
    .map(normalizeModality)
    .filter((item): item is ModelModality => Boolean(item))
  const metadataOutput = uniqueModalities(metadata?.modalities?.output)
    .map(normalizeModality)
    .filter((item): item is ModelModality => Boolean(item))

  const input = archInput.length
    ? archInput
    : fromArchitecture.input.length
      ? fromArchitecture.input
      : metadataInput.length
        ? metadataInput
        : (["text"] as ModelModality[])

  let output: ModelModality[]
  if (archOutput.length) output = archOutput
  else if (fromArchitecture.output.length) output = fromArchitecture.output
  else if (metadataOutput.length) output = metadataOutput
  else output = type === "image" ? ["image"] : ["text"]

  return { input, output }
}

function prettifyID(id: string): string {
  return id
    .replace(/^[a-z0-9_.-]+\//i, "")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase()
      if (["gpt", "glm", "api", "ai", "tts", "vl"].includes(lower)) return lower.toUpperCase()
      if (lower === "kimi") return "Kimi"
      if (lower === "qwen") return "Qwen"
      if (lower === "minimax") return "MiniMax"
      if (lower === "deepseek") return "DeepSeek"
      if (lower === "grok") return "Grok"
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join(" ")
}

function capabilityFromParameters(
  parameters: readonly string[],
  names: readonly string[],
): boolean | undefined {
  if (parameters.length === 0) return undefined
  const set = new Set(parameters.map((item) => item.toLowerCase()))
  if (names.some((name) => set.has(name))) return true
  return undefined
}

interface PricingResult {
  cost: NormalizedCost
  source: NormalizedSources["pricing"]
}

/**
 * Resolve prices. chad AI's own data always wins:
 *   1. OpenRouter-style `pricing` (per token),
 *   2. legacy `*_cost_per_million_tokens` fields (per million),
 *   3. models.dev for whatever is still missing,
 *   4. zero.
 */
function resolvePricing(raw: RawModel, metadata: ModelsDevModel | undefined, multiplier: number): PricingResult {
  const rawPricing = raw.pricing ?? undefined
  const pricingPerToken = {
    input: perTokenToPerMillion(rawPricing?.prompt ?? rawPricing?.input),
    output: perTokenToPerMillion(rawPricing?.completion ?? rawPricing?.output),
    cacheRead: perTokenToPerMillion(rawPricing?.cache_read),
    cacheWrite: perTokenToPerMillion(rawPricing?.cache_write),
    reasoning: perTokenToPerMillion(rawPricing?.reasoning),
  }
  const legacy = {
    input: perMillion(raw.input_cost_per_million_tokens),
    output: perMillion(raw.output_cost_per_million_tokens),
    cacheRead: perMillion(raw.cached_cost_per_million_tokens),
    // The legacy field describes cached *reads*. Writes are not disclosed, so
    // they keep falling through to models.dev or zero.
    cacheWrite: undefined as number | undefined,
  }
  const metadataCost = {
    input: toFiniteNumber(metadata?.cost?.input),
    output: toFiniteNumber(metadata?.cost?.output),
    cacheRead: toFiniteNumber(metadata?.cost?.cache_read),
    cacheWrite: toFiniteNumber(metadata?.cost?.cache_write),
    reasoning: toFiniteNumber(metadata?.cost?.reasoning),
  }

  const hasRawPricing = Object.values(pricingPerToken).some((value) => value !== undefined)
  const hasLegacy = Object.values(legacy).some((value) => value !== undefined)
  const hasMetadata = Object.values(metadataCost).some((value) => value !== undefined)

  const pick = (...values: Array<number | undefined>): number => {
    for (const value of values) {
      if (value !== undefined && Number.isFinite(value)) return value
    }
    return 0
  }

  // Once chad AI supplies any price, every field stays in its currency. Mixing
  // a ruble input price with a USD models.dev cache price would be wrong, so
  // models.dev fills gaps only when upstream supplied no prices at all.
  const upstreamHasPrices = hasRawPricing || hasLegacy
  const fallbackCost = upstreamHasPrices ? undefined : metadataCost
  const cost: NormalizedCost = {
    input: pick(pricingPerToken.input, legacy.input, fallbackCost?.input, 0) * multiplier,
    output: pick(pricingPerToken.output, legacy.output, fallbackCost?.output, 0) * multiplier,
    cacheRead: pick(pricingPerToken.cacheRead, legacy.cacheRead, fallbackCost?.cacheRead, 0) * multiplier,
    cacheWrite: pick(
      pricingPerToken.cacheWrite,
      legacy.cacheWrite,
      fallbackCost?.cacheWrite,
      0,
    ) * multiplier,
    reasoning: pick(pricingPerToken.reasoning, fallbackCost?.reasoning, 0) * multiplier,
  }

  const perMinute = toFiniteNumber(raw.cost_per_minute_rub)
  if (perMinute !== undefined) cost.perMinuteRub = perMinute

  for (const key of ["input", "output", "cacheRead", "cacheWrite", "reasoning"] as const) {
    cost[key] = roundPrice(cost[key])
  }

  const source: NormalizedSources["pricing"] = hasRawPricing
    ? "chadai-pricing"
    : hasLegacy
      ? "chadai-legacy"
      : hasMetadata
        ? "models.dev"
        : "default"

  return { cost, source }
}

function resolveCapabilities(
  raw: RawModel,
  metadata: ModelsDevModel | undefined,
  id: string,
  input: readonly ModelModality[],
): NormalizedCapabilities {
  const parameters = Array.isArray(raw.supported_parameters)
    ? raw.supported_parameters.filter((item): item is string => typeof item === "string")
    : []

  const fromParametersToolCall = capabilityFromParameters(parameters, [
    "tools",
    "tool_choice",
    "function_calling",
    "functions",
  ])
  const fromParametersReasoning = capabilityFromParameters(parameters, [
    "reasoning",
    "include_reasoning",
    "reasoning_effort",
    "thinking",
  ])
  const nameSuggestsReasoning = /(?:^|[-_])(thinking|reasoning|reasoner|o[1-9])(?:$|[-_])/i.test(id)
  const inputSuggestsAttachment = input.some((item) => item !== "text")

  return {
    reasoning: fromParametersReasoning ?? (nameSuggestsReasoning || metadata?.reasoning === true),
    toolCall: fromParametersToolCall ?? metadata?.tool_call ?? true,
    attachment: metadata?.attachment ?? inputSuggestsAttachment,
    temperature: metadata?.temperature ?? true,
    structuredOutput: metadata?.structured_output ?? false,
  }
}

/** Normalize one raw model, enriching it from the models.dev index when possible. */
export function normalizeModel(
  raw: RawModel,
  index?: ModelsDevIndex,
  options: { costMultiplier?: number } = {},
): NormalizedModel {
  const match = index?.match(raw.id, raw.owned_by)
  const resolvedMetadata = match && index ? index.metadataFor(match) : undefined
  const type = inferType(raw.id, resolvedMetadata)
  const modalities = modalitiesFor(raw, resolvedMetadata, type)
  const capabilities = resolveCapabilities(raw, resolvedMetadata, raw.id, modalities.input)
  const pricing = resolvePricing(raw, resolvedMetadata, options.costMultiplier ?? 1)

  const positive = (...values: Array<number | undefined>): number | undefined => {
    for (const value of values) {
      if (value !== undefined && Number.isFinite(value) && value > 0) return value
    }
    return undefined
  }

  const context = Math.max(
    1,
    Math.round(
      positive(
        toFiniteNumber(raw.context_length),
        toFiniteNumber(raw.top_provider?.context_length),
        toFiniteNumber(resolvedMetadata?.limit?.context),
      ) ?? DEFAULT_LIMITS.context,
    ),
  )
  const outputRaw =
    positive(
      toFiniteNumber(raw.top_provider?.max_completion_tokens),
      toFiniteNumber(resolvedMetadata?.limit?.output),
    ) ?? DEFAULT_LIMITS.output
  const output = Math.max(1, Math.min(context, Math.round(outputRaw)))
  const inputLimit = positive(toFiniteNumber(resolvedMetadata?.limit?.input))

  const sources: NormalizedSources = {
    model: "chadai",
    metadata: match
      ? resolvedMetadata
        ? "models.dev"
        : "none"
      : "none",
    pricing: pricing.source,
  }

  const architecture = (raw.architecture ?? undefined) as RawArchitecture | undefined
  const topProvider = (raw.top_provider ?? undefined) as NormalizedModel["topProvider"]

  return {
    id: raw.id,
    name: raw.name?.trim() || resolvedMetadata?.name?.trim() || prettifyID(raw.id),
    ...(raw.description?.trim() || resolvedMetadata?.description
      ? { description: raw.description?.trim() || resolvedMetadata?.description }
      : {}),
    ...(raw.owned_by ? { ownedBy: raw.owned_by } : {}),
    created: Number.isFinite(raw.created) ? (raw.created as number) : 0,
    isOld: raw.is_old_model === true,
    type,
    limit: {
      context,
      ...(inputLimit && inputLimit > 0 ? { input: Math.round(inputLimit) } : {}),
      output,
    },
    cost: pricing.cost,
    capabilities,
    modalities,
    supportedParameters: Array.isArray(raw.supported_parameters)
      ? raw.supported_parameters.filter((item): item is string => typeof item === "string")
      : [],
    ...(architecture ? { architecture } : {}),
    ...(topProvider ? { topProvider } : {}),
    raw,
    ...(resolvedMetadata ? { metadata: resolvedMetadata } : {}),
    ...(match ? { modelsDev: match } : {}),
    sources,
  }
}

/** Normalize a whole `/models` envelope. */
export function normalizeModels(
  payload: RawModelsResponse | RawModel[],
  index?: ModelsDevIndex,
  options: { costMultiplier?: number } = {},
): NormalizedModel[] {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : []

  const seen = new Set<string>()
  const result: NormalizedModel[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== "object" || typeof raw.id !== "string") continue
    const key = normalizeKey(raw.id)
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(normalizeModel(raw, index, options))
  }

  result.sort((a, b) => {
    if (a.isOld !== b.isOld) return a.isOld ? 1 : -1
    return a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" })
  })
  return result
}

/** Split normalized models into the active and legacy collections. */
export function splitCatalog(
  models: NormalizedModel[],
  meta: Omit<CatalogMeta, "modelsCount" | "activeCount" | "legacyCount">,
): NormalizedCatalog {
  const active = models.filter((model) => !model.isOld)
  const legacy = models.filter((model) => model.isOld)
  return {
    active,
    legacy,
    all: models,
    meta: {
      ...meta,
      modelsCount: models.length,
      activeCount: active.length,
      legacyCount: legacy.length,
    },
  }
}

/** True when a model can be used by a chat-oriented harness. */
export function isChatModel(model: NormalizedModel): boolean {
  return model.type === "chat"
}

/** Build an empty catalog for the pathological case where everything failed. */
export function emptyCatalog(meta: Omit<CatalogMeta, "modelsCount" | "activeCount" | "legacyCount">): NormalizedCatalog {
  return splitCatalog([], meta)
}

/** Re-exported for adapters that want to reason about aliases themselves. */
export { modelAliases }