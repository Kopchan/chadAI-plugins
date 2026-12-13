import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildProviderSpecs,
  createChadAIClient,
  createFallbackCatalog,
  createHarnessAdapter,
  ModelsDevIndex,
  modelsURL,
  normalizeModel,
  normalizeModels,
  splitCatalog,
  toProviderModelSpec,
  verifyChadAIToken,
  VERIFY_URL,
} from "../src/index.js"
import type { ModelsDevCatalog, RawModel } from "../src/index.js"

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "chadai-core-"))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const devCatalog: ModelsDevCatalog = {
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    models: {
      "claude-opus-4-5": {
        id: "claude-opus-4-5",
        name: "Claude Opus 4.5",
        reasoning: true,
        tool_call: true,
        attachment: true,
        temperature: false,
        modalities: { input: ["text", "image", "pdf"], output: ["text"] },
        limit: { context: 200_000, output: 64_000 },
        cost: { input: 5, output: 25, cache_read: 0.5 },
        canonical_model_id: "anthropic/claude-opus-4-5",
      },
    },
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    models: {
      "gpt-5.4": {
        id: "gpt-5.4",
        name: "GPT-5.4",
        reasoning: true,
        tool_call: true,
        attachment: true,
        temperature: false,
        modalities: { input: ["text", "image"], output: ["text"] },
        limit: { context: 1_050_000, output: 128_000 },
        cost: { input: 1.25, output: 10, cache_read: 0.125 },
        canonical_model_id: "openai/gpt-5.4",
      },
    },
  },
}

describe("pricing", () => {
  it("prefers OpenRouter-style /v1/models pricing over legacy and models.dev", () => {
    const index = new ModelsDevIndex(devCatalog)
    const raw: RawModel = {
      id: "gpt-5.4",
      owned_by: "openai",
      is_old_model: false,
      input_cost_per_million_tokens: "999",
      output_cost_per_million_tokens: "999",
      cached_cost_per_million_tokens: "99",
      pricing: {
        prompt: "0.000003",
        completion: "0.000015",
        cache_read: "0.0000003",
      },
    }
    const model = normalizeModel(raw, index)
    expect(model.cost.input).toBeCloseTo(3, 6)
    expect(model.cost.output).toBeCloseTo(15, 6)
    expect(model.cost.cacheRead).toBeCloseTo(0.3, 6)
    expect(model.cost.cacheWrite).toBe(0)
    expect(model.sources.pricing).toBe("chadai-pricing")
    expect(model.limit.context).toBe(1_050_000)
    expect(model.limit.output).toBe(128_000)
  })

  it("uses legacy per-million prices when pricing is absent", () => {
    const raw: RawModel = {
      id: "custom-model",
      input_cost_per_million_tokens: "12.5",
      output_cost_per_million_tokens: "50",
      cached_cost_per_million_tokens: "2",
      is_old_model: true,
    }
    const model = normalizeModel(raw)
    expect(model.cost.input).toBe(12.5)
    expect(model.cost.output).toBe(50)
    expect(model.cost.cacheRead).toBe(2)
    expect(model.cost.cacheWrite).toBe(0)
    expect(model.isOld).toBe(true)
    expect(model.sources.pricing).toBe("chadai-legacy")
  })
})

describe("models.dev enrichment", () => {
  it("matches version-position Claude ids and fills limits and capabilities", () => {
    const index = new ModelsDevIndex(devCatalog)
    const model = normalizeModel({ id: "claude-4.5-opus", owned_by: "claude", is_old_model: true }, index)
    expect(model.modelsDev?.providerID).toBe("anthropic")
    expect(model.modelsDev?.modelID).toBe("claude-opus-4-5")
    expect(model.limit.context).toBe(200_000)
    expect(model.limit.output).toBe(64_000)
    expect(model.capabilities.reasoning).toBe(true)
    expect(model.capabilities.attachment).toBe(true)
    expect(model.modalities.input).toEqual(["text", "image", "pdf"])
    expect(model.name).toBe("Anthropic: Claude Opus 4.5")
    expect(model.sources.metadata).toBe("models.dev")
  })

  it("does not override chad AI name or explicit modalities", () => {
    const index = new ModelsDevIndex(devCatalog)
    const model = normalizeModel(
      {
        id: "gpt-5.4",
        name: "Gateway GPT",
        architecture: { input_modalities: ["text"], output_modalities: ["text"] },
        supported_parameters: ["tools", "reasoning"],
      },
      index,
    )
    expect(model.name).toBe("Gateway GPT")
    expect(model.modalities.input).toEqual(["text"])
    expect(model.capabilities.toolCall).toBe(true)
    expect(model.capabilities.reasoning).toBe(true)
  })
})

describe("display names", () => {
  it("disambiguates thinking and web-search variants that share a name", () => {
    const models = normalizeModels([
      { id: "grok-4.7", object: "model", name: "Grok 4.7" },
      { id: "grok-4.7-thinking", object: "model", name: "Grok 4.7" },
      { id: "grok-4.7-with-web-search", object: "model", name: "Grok 4.7" },
      { id: "grok-4.7-thinking-with-web-search", object: "model", name: "Grok 4.7" },
    ] as unknown as RawModel[])

    const names = new Map(models.map((model) => [model.id, model.name]))
    expect(names.get("grok-4.7")).toBe("Grok 4.7")
    expect(names.get("grok-4.7-thinking")).toBe("Grok 4.7 (Thinking)")
    expect(names.get("grok-4.7-with-web-search")).toBe("Grok 4.7 (Web Search)")
    expect(names.get("grok-4.7-thinking-with-web-search")).toBe(
      "Grok 4.7 (Thinking + Web Search)",
    )
    expect(new Set(models.map((model) => model.name)).size).toBe(models.length)
  })

  it("treats -latest as the canonical member of a variant group", () => {
    const models = normalizeModels([
      { id: "grok-4.1-fast-latest", object: "model", name: "Grok 4.1 Fast Latest" },
      { id: "grok-4.1-fast-with-web-search", object: "model", name: "Grok 4.1 Fast With Web Search" },
    ] as unknown as RawModel[])

    const names = new Map(models.map((model) => [model.id, model.name]))
    expect(names.get("grok-4.1-fast-latest")).toBe("Grok 4.1 Fast")
    expect(names.get("grok-4.1-fast-with-web-search")).toBe("Grok 4.1 Fast (Web Search)")
  })

  it("adds the company and normalizes GPT names", () => {
    const models = normalizeModels([
      { id: "gpt-6-luna", object: "model", owned_by: "openai" },
      { id: "gpt-5-thinking", object: "model", owned_by: "openai" },
      { id: "claude-4.6-sonnet", object: "model", owned_by: "claude" },
    ] as unknown as RawModel[])

    const names = new Map(models.map((model) => [model.id, model.name]))
    expect(names.get("gpt-6-luna")).toBe("OpenAI: GPT 6 Luna")
    expect(names.get("gpt-5-thinking")).toBe("OpenAI: GPT 5 (Thinking)")
    expect(names.get("claude-4.6-sonnet")).toBe("Anthropic: Claude 4.6 Sonnet")
  })

  it("keeps efforts off the plain sibling of a -thinking model", () => {
    const models = normalizeModels([
      { id: "gpt-5.2", object: "model", supported_parameters: ["reasoning"] },
      { id: "gpt-5.2-thinking", object: "model", supported_parameters: ["reasoning"] },
      { id: "grok-4.20-latest", object: "model", supported_parameters: ["reasoning"] },
      { id: "grok-4.20-thinking", object: "model", supported_parameters: ["reasoning"] },
    ] as unknown as RawModel[])

    const reasoning = new Map(models.map((model) => [model.id, model.capabilities.reasoning]))
    expect(reasoning.get("gpt-5.2")).toBe(false)
    expect(reasoning.get("gpt-5.2-thinking")).toBe(true)
    expect(reasoning.get("grok-4.20-latest")).toBe(false)
    expect(reasoning.get("grok-4.20-thinking")).toBe(true)
  })

  it("does not offer none/off on a -thinking variant", () => {
    const options = [
      { type: "toggle" },
      { type: "effort", values: ["low", "medium", "high"] },
    ]

    const thinking = normalizeModel({
      id: "gpt-5.2-thinking",
      object: "model",
      owned_by: "openai",
      supported_parameters: ["reasoning"],
    })
    thinking.metadata = { id: "gpt-5.2", reasoning_options: options }
    const thinkingSpec = toProviderModelSpec(thinking)
    expect(thinkingSpec.reasoning.supported).toBe(true)
    expect(thinkingSpec.reasoning.toggle).toBe(false)
    expect(thinkingSpec.reasoning.efforts).not.toContain("none")
    expect(thinkingSpec.reasoning.efforts).toEqual(["low", "medium", "high"])

    const plain = normalizeModel({
      id: "gpt-5.2",
      object: "model",
      owned_by: "openai",
      supported_parameters: ["reasoning"],
    })
    plain.metadata = { id: "gpt-5.2", reasoning_options: options }
    expect(toProviderModelSpec(plain).reasoning.efforts).toContain("none")
  })

  it("normalizes GLM dashes like GPT and keeps variant suffixes", () => {
    const models = normalizeModels([
      { id: "glm-5.4", object: "model", name: "GLM-5.4", owned_by: "glm" },
      { id: "glm-5.3-flash", object: "model", name: "GLM-5.3 Flash", owned_by: "glm" },
      { id: "minimax-m4", object: "model", name: "MiniMax-M4", owned_by: "minimax" },
      { id: "minimax-m3.1", object: "model", name: "MiniMax-M3.1 Flash", owned_by: "minimax" },
      { id: "command-r-plus", object: "model", name: "Command-R-Plus", owned_by: "cohere" },
      { id: "qwen3.8-max", object: "model", name: "Qwen3.8 Max", owned_by: "qwen" },
    ] as unknown as RawModel[])

    const names = new Map(models.map((model) => [model.id, model.name]))
    expect(names.get("glm-5.4")).toBe("Zhipu: GLM 5.4")
    expect(names.get("glm-5.3-flash")).toBe("Zhipu: GLM 5.3 Flash")
    expect(names.get("minimax-m4")).toBe("MiniMax M4")
    expect(names.get("minimax-m3.1")).toBe("MiniMax M3.1 Flash")
    expect(names.get("command-r-plus")).toBe("Cohere: Command R Plus")
    expect(names.get("qwen3.8-max")).toBe("Alibaba: Qwen 3.8 Max")
  })

  it("does not repeat a company already present in the name", () => {
    const model = normalizeModel({
      id: "claude-4.5-haiku",
      name: "Anthropic: Claude 4.5 Haiku",
      owned_by: "claude",
    })
    expect(model.name).toBe("Anthropic: Claude 4.5 Haiku")

    const openai = normalizeModel({
      id: "gpt-5",
      name: "OpenAI GPT-5",
      owned_by: "openai",
    })
    expect(openai.name).toBe("OpenAI GPT 5")
  })

  it("collapses a company repeated because the family starts with it", () => {
    const deepseek = normalizeModel({
      id: "deepseek-v4.1-flash",
      name: "DeepSeek: DeepSeek V4.1 Flash",
      owned_by: "deepseek",
    })
    expect(deepseek.name).toBe("DeepSeek V4.1 Flash")

    const minimax = normalizeModel({
      id: "minimax-m3.1",
      name: "MiniMax: MiniMax M3.1",
      owned_by: "minimax",
    })
    expect(minimax.name).toBe("MiniMax M3.1")

    const anthropic = normalizeModel({
      id: "claude-opus-4-5",
      name: "Anthropic: Anthropic: Claude Opus 4.5",
      owned_by: "claude",
    })
    expect(anthropic.name).toBe("Anthropic: Claude Opus 4.5")
  })
})

describe("catalog splitting", () => {
  it("splits active and legacy models", () => {
    const models = normalizeModels(
      {
        data: [
          { id: "new-model", is_old_model: false },
          { id: "old-model", is_old_model: true },
          { id: "implicit-active" },
        ],
      },
      new ModelsDevIndex(devCatalog),
    )
    const catalog = splitCatalog(models, {
      fetchedAt: 1,
      modelsSource: "network",
      modelsDevSource: "network",
      warnings: [],
    })
    expect(catalog.active.map((model) => model.id)).toEqual(["implicit-active", "new-model"])
    expect(catalog.legacy.map((model) => model.id)).toEqual(["old-model"])
    expect(catalog.meta.activeCount).toBe(2)
    expect(catalog.meta.legacyCount).toBe(1)
  })
})

describe("network resilience", () => {
  it("falls back to the bundled catalog when both endpoints are down", async () => {
    const dir = await tempDir()
    const client = createChadAIClient({
      apiKey: "chad-test",
      cacheDir: dir,
      modelsDevURL: "https://invalid.example/models.json",
      fetch: async () => {
        throw new Error("offline")
      },
    })
    const catalog = await client.load()
    expect(catalog.all.length).toBeGreaterThan(50)
    expect(catalog.meta.modelsSource).toBe("builtin")
    expect(["builtin", "package"]).toContain(catalog.meta.modelsDevSource)
    expect(catalog.meta.warnings.join("\n")).toContain("unavailable")
  })

  it("sends a Bearer token and reuses the disk cache offline", async () => {
    const dir = await tempDir()
    const requests: Array<{ url: string; authorization?: string }> = []
    const payload = {
      object: "list",
      data: [
        {
          id: "gpt-5.4",
          object: "model",
          owned_by: "openai",
          is_old_model: false,
          input_cost_per_million_tokens: "1",
          output_cost_per_million_tokens: "2",
        },
      ],
    }
    const fetchMock: typeof fetch = async (input, init) => {
      requests.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization") ?? undefined,
      })
      if (String(input).includes("models.dev")) {
        throw new Error("models.dev unavailable in test")
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }

    const online = createChadAIClient({
      apiKey: "chad-secret",
      cacheDir: dir,
      modelsDevURL: "https://invalid.example/models.json",
      fetch: fetchMock,
    })
    const first = await online.load()
    const modelRequest = requests.find((request) => request.url.endsWith("/models"))
    expect(modelRequest?.authorization).toBe("Bearer chad-secret")
    expect(first.meta.modelsSource).toBe("network")
    expect(first.all).toHaveLength(1)

    const offline = createChadAIClient({
      cacheDir: dir,
      offline: true,
      fetch: fetchMock,
    })
    const second = await offline.load()
    expect(second.meta.modelsSource).toBe("cache")
    expect(second.all[0]?.id).toBe("gpt-5.4")
  })

  it("builds the default models URL", () => {
    expect(modelsURL({ baseURL: "https://chadgpt.ru/api/v1/" })).toBe(
      "https://chadgpt.ru/api/v1/models",
    )
    expect(modelsURL({ modelsURL: "https://example.test/custom/models" })).toBe(
      "https://example.test/custom/models",
    )
  })
})

describe("token verification", () => {
  it("sends a Bearer token to the public verification URL", async () => {
    let authorization: string | undefined
    const result = await verifyChadAIToken({
      token: "chad-verify",
      fetch: async (_input, init) => {
        authorization = new Headers(init?.headers).get("authorization") ?? undefined
        return new Response("ok", { status: 200 })
      },
    })
    expect(result.ok).toBe(true)
    expect(result.status).toBe(200)
    expect(result.url).toBe(VERIFY_URL)
    expect(authorization).toBe("Bearer chad-verify")
  })

  it("reports 401/403 as a rejected token", async () => {
    const result = await verifyChadAIToken({
      token: "chad-wrong",
      fetch: async () => new Response("no", { status: 401 }),
    })
    expect(result.ok).toBe(false)
    expect(result.status).toBe(401)
  })
})

describe("adapter helper", () => {
  it("maps the two provider specs and filters non-chat models by default", () => {
    const catalog = createFallbackCatalog()
    const specs = buildProviderSpecs(catalog, {
      baseURL: "https://chadgpt.ru/api/v1",
      apiKey: "chad-test",
      showLegacy: true,
    })
    expect(specs.map((spec) => spec.id)).toEqual(["chadai", "chadai-legacy"])
    expect(specs[0]?.name).toBe("chad AI")
    expect(specs[1]?.name).toBe("chad AI (Legacy)")
    expect(specs[0]?.models.every((model) => model.type === "chat")).toBe(true)
    expect(specs[0]?.models.length).toBeGreaterThan(0)
    expect(specs[1]?.models.length).toBeGreaterThan(0)
  })

  it("lets a future harness be one mapper", async () => {
    const adapter = createHarnessAdapter("test-harness", (catalog) => ({
      modelCount: catalog.active.length,
      ids: catalog.active.slice(0, 2).map((model) => model.id),
    }))
    const result = await adapter.load({
      offline: true,
      cacheDir: await tempDir(),
    })
    expect(result.modelCount).toBeGreaterThan(0)
    expect(result.ids).toHaveLength(2)
  })
})