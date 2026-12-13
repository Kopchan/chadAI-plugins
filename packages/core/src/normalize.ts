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

/** Company labels for the `owned_by` values chad AI returns. */
const VENDOR_NAMES: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  claude: "Anthropic",
  google: "Google",
  gemini: "Google",
  deepseek: "DeepSeek",
  zhipu: "Zhipu",
  glm: "Zhipu",
  moonshot: "Moonshot",
  kimi: "Moonshot",
  alibaba: "Alibaba",
  qwen: "Alibaba",
  minimax: "MiniMax",
  amazon: "Amazon",
  xai: "xAI",
  grok: "xAI",
  mistral: "Mistral",
  meta: "Meta",
}

/** Resolve `owned_by` to a company label for display. */
function vendorLabel(ownedBy: string | undefined): string | undefined {
  const raw = ownedBy?.trim()
  if (!raw) return undefined
  const mapped = VENDOR_NAMES[raw.toLowerCase()]
  if (mapped) return mapped
  return raw
    .replace(/[/_]+/g, "-")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

/**
 * Whether a display name already carries the company (`Anthropic: Claude …`).
 *
 * Some catalogs (including chad AI's own `name` field) prefix the vendor, and
 * blindly adding it again produces `Anthropic: Anthropic: Claude`.
 */
function hasVendorPrefix(name: string, vendor: string): boolean {
  const escaped = vendor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`^\\s*${escaped}\\b\\s*:?`, "i").test(name)
}

/**
 * Collapse `DeepSeek: DeepSeek V4.1 Flash` to `DeepSeek V4.1 Flash`.
 *
 * The live catalog repeats the company when the model family is named after
 * it; one occurrence is enough for display.
 */
function collapseRepeatedVendor(name: string, vendor: string | undefined): string {
  if (!vendor) return name
  const escaped = vendor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const patterns = [
    new RegExp(`^\\s*${escaped}\\s*:\\s*(?=${escaped}\\b)`, "i"),
    new RegExp(`^\\s*${escaped}\\s+(?=${escaped}\\b)`, "i"),
  ]

  let result = name
  for (let pass = 0; pass < 3; pass += 1) {
    const previous = result
    for (const pattern of patterns) result = result.replace(pattern, "")
    if (result === previous) break
  }
  return result.trimStart()
}

/**
 * Clean up display names that arrive in a raw identifier shape.
 *
 * `gpt-5-thinking` comes straight from a metadata provider; the rest of the
 * catalog uses spaced names. Every hyphen becomes a space, so `MiniMax-M4`,
 * `GPT-5.2` and `Command-R-Plus` read as words rather than identifiers.
 */
function formatDisplayName(value: string): string {
  const trimmed = value.trim()
  const looksLikeID = /^[a-z0-9][a-z0-9._+-]*$/.test(trimmed) && /[-_.]/.test(trimmed)
  const normalized = looksLikeID ? prettifyID(trimmed) : trimmed
  return normalized
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\bQwen(?=\d)/gi, "Qwen ")
    .trim()
}

/** Variant suffixes that chad AI exposes as separate model ids. */
const VARIANT_SUFFIXES: ReadonlyArray<{ suffix: string; label: string }> = [
  { suffix: "-thinking-with-web-search", label: "Thinking + Web Search" },
  { suffix: "-with-web-search", label: "Web Search" },
  { suffix: "-thinking", label: "Thinking" },
]

/** Remove words that restate a variant suffix from the end of a name. */
function stripVariantWords(name: string): string {
  const patterns = [
    /\s*\((?:thinking \+ web search|thinking|web search)\)\s*$/i,
    /\s+thinking\s+with\s+web\s+search\s*$/i,
    /\s+with\s+web\s+search\s*$/i,
    /\s+thinking\s*$/i,
  ]
  let result = name
  for (let pass = 0; pass < 3; pass += 1) {
    const previous = result
    for (const pattern of patterns) result = result.replace(pattern, "")
    if (result === previous) break
  }
  return result.trim()
}

/**
 * Give `-thinking` / `-with-web-search` ids a consistent parenthetical suffix,
 * independent of whether the catalog names the variants identically.
 */
function normalizeVariantName(id: string, name: string): string {
  const lower = id.toLowerCase()
  const variant = VARIANT_SUFFIXES.find(({ suffix }) => lower.endsWith(suffix))
  if (variant) {
    const base = stripVariantWords(name)
    return `${base} (${variant.label})`
  }
  // `-latest` is the canonical entry, not a feature worth showing.
  if (lower.endsWith("-latest")) {
    return name.replace(/\s+latest\s*$/i, "").trim()
  }
  return name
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

  const vendor = vendorLabel(raw.owned_by)
  const displayName = collapseRepeatedVendor(
    normalizeVariantName(
      raw.id,
      formatDisplayName(
        raw.name?.trim() || resolvedMetadata?.name?.trim() || prettifyID(raw.id),
      ),
    ),
    vendor,
  )
  const needsVendor =
    vendor !== undefined && !hasVendorPrefix(displayName, vendor)

  return {
    id: raw.id,
    name: needsVendor ? `${vendor}: ${displayName}` : displayName,
    ...(raw.description?.trim() || resolvedMetadata?.description
      ? { description: raw.description?.trim() || resolvedMetadata?.description }
      : {}),
    ...(raw.owned_by ? { ownedBy: raw.owned_by } : {}),
    ...(vendor ? { vendor } : {}),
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

/**
 * Labels for the variant suffixes chad AI uses as separate model ids.
 * Kept small and explicit: unknown suffixes fall back to a prettified tail.
 */
const VARIANT_LABELS: Record<string, string> = {
  thinking: "Thinking",
  "with-web-search": "Web Search",
  "thinking-with-web-search": "Thinking + Web Search",
  reasoning: "Reasoning",
  "with-reasoning": "Reasoning",
  fast: "Fast",
  mini: "Mini",
  nano: "Nano",
  pro: "Pro",
  max: "Max",
}

/** Longest common prefix shared by every id in a collision group. */
function commonPrefix(values: readonly string[]): string {
  if (values.length === 0) return ""
  let prefix = values[0] ?? ""
  for (const value of values.slice(1)) {
    let index = 0
    while (index < prefix.length && index < value.length && prefix[index] === value[index]) {
      index += 1
    }
    prefix = prefix.slice(0, index)
    if (!prefix) break
  }
  return prefix.replace(/[-_.+/]+$/, "")
}

/** Human label for the part of an id that follows the shared prefix. */
function variantLabel(tail: string): string | undefined {
  const normalized = tail.toLowerCase()
  if (!normalized || normalized === "latest") return undefined
  const known = VARIANT_LABELS[normalized]
  if (known) return known
  return normalized
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

/**
 * Give every model a unique display name.
 *
 * chad AI exposes `-thinking` and `-with-web-search` as separate ids, while
 * models.dev names them all the same (`Grok 4.7`). A picker that shows only
 * names then looks like four identical entries, so variants get a parenthetical
 * qualifier and any remaining clash falls back to the full id.
 */
function disambiguateNames(models: NormalizedModel[]): NormalizedModel[] {
  const groups = new Map<string, NormalizedModel[]>()
  for (const model of models) {
    const group = groups.get(model.name)
    if (group) group.push(model)
    else groups.set(model.name, [model])
  }

  for (const [name, group] of groups) {
    if (group.length < 2) continue
    const prefix = commonPrefix(group.map((model) => model.id))
    for (const model of group) {
      const tail = prefix && model.id.startsWith(prefix)
        ? model.id.slice(prefix.length).replace(/^[-_.+/]+/, "")
        : ""
      const label = variantLabel(tail)
      model.name = label ? `${name} (${label})` : name
    }
  }

  // Two different ids can still produce one label (or no shared prefix);
  // append the id so no two entries are indistinguishable.
  const seen = new Map<string, number>()
  for (const model of models) {
    const count = seen.get(model.name) ?? 0
    seen.set(model.name, count + 1)
    if (count > 0) model.name = `${model.name} [${model.id}]`
  }

  return models
}

/**
 * A family that ships both `x` and `x-thinking` uses the plain id as the
 * non-reasoning mode: effort belongs to the explicit thinking variant. This
 * also prevents models.dev from advertising efforts on the plain sibling just
 * because the upstream vendor supports reasoning.
 */
function applyThinkingVariantCapabilities(models: NormalizedModel[]): void {
  const thinkingBases = new Set<string>()
  for (const model of models) {
    if (/-thinking(?=$|-)/i.test(model.id)) {
      thinkingBases.add(model.id.replace(/-thinking(?=$|-)/i, ""))
    }
  }
  if (thinkingBases.size === 0) return

  for (const model of models) {
    const canonical = model.id.replace(/-latest$/i, "")
    if (thinkingBases.has(model.id) || thinkingBases.has(canonical)) {
      model.capabilities.reasoning = false
    }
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

  disambiguateNames(result)
  applyThinkingVariantCapabilities(result)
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