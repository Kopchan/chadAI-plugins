#!/usr/bin/env node
/**
 * Regenerate the bundled offline catalog.
 *
 * Usage:
 *   CHADAI_API_KEY=chad-... node scripts/generate-fallback.mjs
 *
 * Reads `.env` from the repository root when the variable is not already set.
 * The generated files contain public model metadata and prices only; the API
 * key is never written.
 */
import { readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const outDir = join(root, "packages", "core", "src", "fallback")

const PROVIDER_PRIORITY = {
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

const LAB_PROVIDER_ALIASES = {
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

function normalizeKey(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/^[a-z0-9_.-]+\//i, "")
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/\./g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
}

function stripProviderPrefix(value) {
  return String(value).replace(/^[a-z0-9_.-]+\//i, "")
}

function modelAliases(id) {
  const aliases = new Set()
  const add = (value) => {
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
  for (const suffix of ["-with-web-search", "-thinking", "-latest"]) {
    if (current.endsWith(suffix)) {
      current = current.slice(0, -suffix.length)
      add(current)
    }
  }
  const claude = base.match(/^claude-(\d+(?:\.\d+)?)-([a-z]+)(-thinking)?$/i)
  if (claude) {
    const version = claude[1].replace(/\./g, "-")
    const family = claude[2]
    const thinking = claude[3] ?? ""
    add(`claude-${family}-${version}${thinking}`)
    add(`claude-${family}-${version}`)
  }
  return [...aliases]
}

function buildIndex(catalog) {
  const byKey = new Map()
  for (const [providerID, provider] of Object.entries(catalog)) {
    if (!provider || typeof provider !== "object" || !provider.models) continue
    for (const [modelKey, model] of Object.entries(provider.models)) {
      if (!model || typeof model !== "object") continue
      const id = typeof model.id === "string" && model.id ? model.id : modelKey
      const key = normalizeKey(id)
      const canonicalKey = model.canonical_model_id ? normalizeKey(model.canonical_model_id) : undefined
      const entry = {
        providerID,
        modelID: id,
        model,
        key,
        canonicalKey,
        providerBonus: PROVIDER_PRIORITY[providerID] ?? 10,
      }
      for (const candidate of new Set([key, canonicalKey].filter(Boolean))) {
        const bucket = byKey.get(candidate)
        if (bucket) bucket.push(entry)
        else byKey.set(candidate, [entry])
      }
    }
  }
  return byKey
}

function match(index, id, ownedBy) {
  const aliases = new Set(modelAliases(id))
  const baseline = normalizeKey(stripProviderPrefix(id))
  const labProviders = ownedBy ? LAB_PROVIDER_ALIASES[String(ownedBy).toLowerCase()] : undefined
  const candidates = new Set()
  for (const alias of aliases) for (const entry of index.get(alias) ?? []) candidates.add(entry)
  for (const entry of index.get(baseline) ?? []) candidates.add(entry)
  let best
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
  return best && best.score >= 100 ? best.entry : undefined
}

function inferType(id, metadata) {
  if (metadata?.type) return metadata.type
  const lower = id.toLowerCase()
  if (lower.includes("embedding") || lower.includes("embed-")) return "embedding"
  if (lower.includes("transcrib") || lower.includes("whisper")) return "transcription"
  if (lower.includes("rerank")) return "reranking"
  if (lower.includes("tts") || lower.includes("speech")) return "speech"
  if (lower.includes("dall-e") || lower.includes("stable-diffusion") || lower.includes("image")) return "image"
  return "chat"
}

function pretty(id) {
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

async function readEnv() {
  if (process.env.CHADAI_API_KEY) return
  try {
    const text = await readFile(join(root, ".env"), "utf8")
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (!match) continue
      process.env[match[1]] ??= match[2].replace(/^["']|["']$/g, "")
    }
  } catch {
    // No .env is fine; the request below will fail with a clear 401.
  }
}

await readEnv()
const apiKey = process.env.CHADAI_API_KEY?.trim()
if (!apiKey) {
  console.error("CHADAI_API_KEY is required")
  process.exit(1)
}

console.log("Fetching chad AI /models ...")
const baseURL = (process.env.CHADAI_BASE_URL?.trim() || "https://chadgpt.ru/api/v1").replace(/\/+$/, "")
const modelsResponse = await fetch(`${baseURL}/models`, {
  headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
})
if (!modelsResponse.ok) {
  console.error(`chad AI returned HTTP ${modelsResponse.status}`)
  process.exit(1)
}
const chad = await modelsResponse.json()
const models = Array.isArray(chad.data) ? chad.data : []

console.log("Fetching models.dev ...")
const devResponse = await fetch("https://models.dev/api.json", {
  headers: { accept: "application/json" },
})
if (!devResponse.ok) {
  console.error(`models.dev returned HTTP ${devResponse.status}`)
  process.exit(1)
}
const dev = await devResponse.json()
const index = buildIndex(dev)

const builtinProvider = {
  id: "chadai-builtin",
  name: "chad AI built-in metadata",
  models: {},
}
let matched = 0

for (const raw of models) {
  if (!raw?.id) continue
  const best = match(index, raw.id, raw.owned_by)
  if (best) matched += 1
  const metadata = best?.model
  const type = inferType(raw.id, metadata)
  const limit = {
    context: raw.context_length ?? raw.top_provider?.context_length ?? metadata?.limit?.context ?? 128000,
    output:
      raw.top_provider?.max_completion_tokens ?? metadata?.limit?.output ?? 8192,
  }
  if (metadata?.limit?.input) limit.input = metadata.limit.input
  const modalities = metadata?.modalities ?? {
    input: type === "image" ? ["text", "image"] : ["text"],
    output: type === "image" ? ["image"] : ["text"],
  }
  builtinProvider.models[raw.id] = {
    id: raw.id,
    name: raw.name ?? metadata?.name ?? pretty(raw.id),
    type,
    reasoning: metadata?.reasoning ?? /(?:^|[-_])(thinking|reasoning)(?:$|[-_])/i.test(raw.id),
    tool_call: metadata?.tool_call ?? true,
    attachment:
      metadata?.attachment ?? modalities.input.some((value) => value !== "text"),
    temperature: metadata?.temperature ?? true,
    structured_output: metadata?.structured_output ?? false,
    modalities,
    limit,
    ...(metadata?.cost ? { cost: metadata.cost } : {}),
    ...(metadata?.canonical_model_id ? { canonical_model_id: metadata.canonical_model_id } : {}),
  }
}

const modelsDev = { "chadai-builtin": builtinProvider }
const now = Date.now()

const header = `// Generated by scripts/generate-fallback.mjs. Do not edit by hand.\n`

await writeFile(
  join(outDir, "builtin-models-dev.ts"),
  `${header}import type { ModelsDevCatalog } from "../types.js"\n\nexport const BUILTIN_MODELS_DEV_FETCHED_AT = ${now}\n\nexport const BUILTIN_MODELS_DEV = JSON.parse(${JSON.stringify(
    JSON.stringify(modelsDev),
  )}) as unknown as ModelsDevCatalog\n`,
  "utf8",
)

const chadModels = models.map((raw) => ({
  id: raw.id,
  object: raw.object ?? "model",
  created: raw.created ?? 0,
  ...(raw.owned_by ? { owned_by: raw.owned_by } : {}),
  ...(raw.is_old_model !== undefined ? { is_old_model: raw.is_old_model } : {}),
  ...(raw.name ? { name: raw.name } : {}),
  ...(raw.input_cost_per_million_tokens !== undefined
    ? { input_cost_per_million_tokens: raw.input_cost_per_million_tokens }
    : {}),
  ...(raw.output_cost_per_million_tokens !== undefined
    ? { output_cost_per_million_tokens: raw.output_cost_per_million_tokens }
    : {}),
  ...(raw.cached_cost_per_million_tokens !== undefined
    ? { cached_cost_per_million_tokens: raw.cached_cost_per_million_tokens }
    : {}),
  ...(raw.cost_per_minute_rub !== undefined ? { cost_per_minute_rub: raw.cost_per_minute_rub } : {}),
  ...(raw.context_length !== undefined ? { context_length: raw.context_length } : {}),
  ...(raw.pricing ? { pricing: raw.pricing } : {}),
  ...(raw.architecture ? { architecture: raw.architecture } : {}),
  ...(raw.top_provider ? { top_provider: raw.top_provider } : {}),
  ...(raw.supported_parameters ? { supported_parameters: raw.supported_parameters } : {}),
}))

await writeFile(
  join(outDir, "builtin-chad-models.ts"),
  `${header}import type { RawModel } from "../types.js"\n\nexport const BUILTIN_CHAD_MODELS_FETCHED_AT = ${now}\n\nexport const FALLBACK_CHAD_MODELS = ${JSON.stringify(
    chadModels,
    null,
    2,
  )} as RawModel[]\n`,
  "utf8",
)

console.log(
  `Wrote ${models.length} fallback models (${matched} enriched from models.dev) to ${outDir}`,
)