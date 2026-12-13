import { describe, expect, it } from "vitest"
import { createFallbackCatalog } from "chadai-plugin-core"
import {
  applyOpenCodeConfig,
  createOpenCodeProviderConfig,
  parseOpenCodeOptions,
  type MutableOpenCodeConfig,
} from "../src/config.js"

describe("OpenCode provider mapping", () => {
  const catalog = createFallbackCatalog()

  it("writes both providers with the openai-compatible package", () => {
    const providers = createOpenCodeProviderConfig(catalog, {
      baseURL: "https://chadgpt.ru/api/v1",
      apiKey: "chad-test",
      showLegacy: true,
    })

    expect(Object.keys(providers)).toEqual(["chadai", "chadai-legacy"])
    expect(providers.chadai?.name).toBe("chad AI")
    expect(providers["chadai-legacy"]?.name).toBe("chad AI (Legacy)")
    expect(providers.chadai?.npm).toBe("@ai-sdk/openai-compatible")
    expect(providers.chadai?.options?.baseURL).toBe("https://chadgpt.ru/api/v1")
    expect(providers.chadai?.options?.apiKey).toBe("chad-test")
    expect(providers.chadai?.env).toEqual(["CHADAI_API_KEY"])

    const model = providers.chadai?.models?.["gpt-6.3-astra"]
    expect(model).toBeDefined()
    expect(model?.limit.context).toBeGreaterThan(0)
    expect(model?.limit.output).toBeGreaterThan(0)
    expect(model?.cost.input).toBeGreaterThan(0)
    expect(model?.modalities.input).toContain("text")
    expect(model?.reasoning).toBe(true)
    expect(model?.tool_call).toBe(true)
  })

  it("omits legacy when showLegacy is false", () => {
    const providers = createOpenCodeProviderConfig(catalog, { showLegacy: false })
    expect(Object.keys(providers)).toEqual(["chadai"])
  })

  it("excludes non-chat models unless explicitly requested", () => {
    const chatOnly = createOpenCodeProviderConfig(catalog, { showLegacy: false })
    expect(chatOnly.chadai?.models?.["text-embedding-3-small"]).toBeUndefined()

    const everything = createOpenCodeProviderConfig(catalog, {
      showLegacy: false,
      includeNonChat: true,
    })
    expect(everything.chadai?.models?.["text-embedding-3-small"]).toBeDefined()
  })

  it("preserves user overrides while merging generated models", () => {
    const generated = createOpenCodeProviderConfig(catalog, {
      baseURL: "https://chadgpt.ru/api/v1",
      apiKey: "chad-test",
    })
    const target: MutableOpenCodeConfig = {
      provider: {
        chadai: {
          name: "My chad AI",
          npm: "@custom/package",
          options: { baseURL: "https://proxy.test/v1" },
          models: {
            "gpt-6.3-astra": {
              name: "My GPT",
              limit: { context: 1, output: 1 },
              cost: { input: 1, output: 1 },
              reasoning: false,
              tool_call: false,
              attachment: false,
              temperature: false,
              modalities: { input: ["text"], output: ["text"] },
            },
          },
        },
      },
    }

    applyOpenCodeConfig(target, generated)
    expect(target.provider?.chadai?.name).toBe("My chad AI")
    expect(target.provider?.chadai?.npm).toBe("@custom/package")
    expect(target.provider?.chadai?.options?.baseURL).toBe("https://proxy.test/v1")
    expect(target.provider?.chadai?.options?.apiKey).toBe("chad-test")
    expect(target.provider?.chadai?.models?.["gpt-6.3-astra"]?.name).toBe("My GPT")
    expect(Object.keys(target.provider?.chadai?.models ?? {}).length).toBeGreaterThan(1)
    expect(target.provider?.["chadai-legacy"]).toBeDefined()
  })
})

describe("plugin option parsing", () => {
  it("accepts typed options and ignores junk", () => {
    const options = parseOpenCodeOptions({
      apiKey: "chad-test",
      showLegacy: false,
      modelsTtlMs: 1000,
      headers: { "x-tenant": "demo", bad: 42 },
      unknown: true,
    })
    expect(options.apiKey).toBe("chad-test")
    expect(options.showLegacy).toBe(false)
    expect(options.modelsTtlMs).toBe(1000)
    expect(options.headers).toEqual({ "x-tenant": "demo" })
  })
})