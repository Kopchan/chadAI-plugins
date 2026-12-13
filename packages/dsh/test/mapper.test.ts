import { describe, expect, it } from "vitest"
import { createFallbackCatalog } from "chadai-plugin-core"
import { mapRouteModels, toPiModel } from "../src/mapper.js"

describe("DSH pi-ai mapping", () => {
  const catalog = createFallbackCatalog()

  it("maps active models to openai-completions pi-ai records", () => {
    const models = mapRouteModels(catalog, {
      legacy: false,
      providerID: "chadai",
      baseURL: "https://chadgpt.ru/api/v1",
    })
    expect(models.length).toBeGreaterThan(0)
    const model = models.find((item) => item.id === "gpt-6.3-astra")
    expect(model).toBeDefined()
    expect(model?.provider).toBe("chadai")
    expect(model?.api).toBe("openai-completions")
    expect(model?.baseUrl).toBe("https://chadgpt.ru/api/v1")
    expect(model?.contextWindow).toBeGreaterThan(0)
    expect(model?.maxTokens).toBeGreaterThan(0)
    expect(model?.maxTokens).toBeLessThanOrEqual(model?.contextWindow ?? 0)
    expect(model?.cost.input).toBeGreaterThan(0)
    expect(model?.input).toContain("text")
    expect(model?.input).toContain("image")
    expect(model?.reasoning).toBe(true)
  })

  it("keeps legacy and active routes separate", () => {
    const active = mapRouteModels(catalog, {
      legacy: false,
      providerID: "chadai",
      baseURL: "https://chadgpt.ru/api/v1",
    })
    const legacy = mapRouteModels(catalog, {
      legacy: true,
      providerID: "chadai-legacy",
      baseURL: "https://chadgpt.ru/api/v1",
    })
    expect(active.every((model) => model.provider === "chadai")).toBe(true)
    expect(legacy.every((model) => model.provider === "chadai-legacy")).toBe(true)
    expect(active.map((model) => model.id)).not.toContain(legacy[0]?.id)
  })

  it("filters non-chat models by default", () => {
    const models = mapRouteModels(catalog, {
      legacy: false,
      providerID: "chadai",
      baseURL: "https://chadgpt.ru/api/v1",
    })
    expect(models.map((model) => model.id)).not.toContain("text-embedding-3-small")
  })

  it("clamps output capacity to the context window", () => {
    const model = toPiModel(
      {
        id: "tiny",
        name: "Tiny",
        created: 0,
        isOld: false,
        type: "chat",
        limit: { context: 1000, output: 5000 },
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
        capabilities: {
          reasoning: false,
          toolCall: true,
          attachment: false,
          temperature: true,
          structuredOutput: false,
        },
        modalities: { input: ["text"], output: ["text"] },
        supportedParameters: [],
        raw: { id: "tiny" },
        sources: { model: "chadai", metadata: "none", pricing: "default" },
      },
      "chadai",
      "https://example.test/v1",
    )
    expect(model.maxTokens).toBe(1000)
  })

  it("treats a -thinking id as reasoning even when metadata says otherwise", () => {
    const model = toPiModel(
      {
        id: "grok-4.7-thinking",
        name: "xAI: Grok 4.7 (Thinking)",
        created: 0,
        isOld: false,
        type: "chat",
        limit: { context: 1000, output: 5000 },
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
        capabilities: {
          reasoning: false,
          toolCall: true,
          attachment: false,
          temperature: true,
          structuredOutput: false,
        },
        modalities: { input: ["text"], output: ["text"] },
        supportedParameters: [],
        raw: { id: "grok-4.7-thinking" },
        sources: { model: "chadai", metadata: "none", pricing: "default" },
      },
      "chadai",
      "https://example.test/v1",
    )
    expect(model.reasoning).toBe(true)
    expect(model.compat?.supportsReasoningEffort).toBe(true)
    expect(model.thinkingLevelMap?.off).toBeNull()
  })
})