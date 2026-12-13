import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildProviderSpecs, createFallbackCatalog } from "chadai-plugin-core"
import { afterEach, describe, expect, it } from "vitest"
import { setup, toV2ModelInfo, toV2ProviderInfo } from "../src/v2.js"

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("OpenCode V2 mapping", () => {
  const catalog = createFallbackCatalog()
  const specs = buildProviderSpecs(catalog, {
    baseURL: "https://chadgpt.ru/api/v1",
    apiKey: "chad-test",
    showLegacy: true,
  })

  it("maps a provider to Provider.Info", () => {
    const spec = specs[0]
    expect(spec).toBeDefined()
    const info = toV2ProviderInfo(spec!)
    expect(info.id).toBe("chadai")
    expect(info.name).toBe("chad AI")
    expect(info.activation).toBe("enabled")
    expect(info.package).toBe("@opencode/ai/providers/openai-compatible")
    expect((info.settings as Record<string, unknown>).apiKey).toBe("chad-test")
  })

  it("is a no-op in a V1 context without a provider domain", async () => {
    await expect(setup({} as never)).resolves.toBeUndefined()
  })

  it("maps a model to Model.Info with limits, cost and modalities", () => {
    const spec = specs[0]
    const modelSpec = spec?.models.find((model) => model.id === "gpt-6.3-astra")
    expect(modelSpec).toBeDefined()
    const info = toV2ModelInfo(modelSpec!, "chadai")
    expect(info.id).toBe("gpt-6.3-astra")
    expect(info.providerID).toBe("chadai")
    expect(info.family).toBe("gpt-6.3-astra")
    expect(info.name).toBe("OpenAI: GPT 6.3 Astra")
    expect(info.limit.context).toBeGreaterThan(0)
    expect(info.limit.output).toBeGreaterThan(0)
    expect(info.cost[0]?.input).toBeGreaterThan(0)
    expect(info.capabilities.tools).toBe(true)
    expect(info.capabilities.input).toContain("image")
    expect(info.enabled).toBe(true)
  })
})

describe("universal plugin entrypoint", () => {
  it("exposes V2 setup and V1 server on the same default export", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chadai-opencode-plugin-"))
    dirs.push(dir)
    const module = await import("../src/index.js")
    expect(module.default.id).toBe("chadai")
    expect(typeof module.default.setup).toBe("function")
    expect(typeof module.default.server).toBe("function")

    const hooks = await module.default.server({} as never, {
      offline: true,
      cacheDir: dir,
      showLegacy: false,
    })
    expect(typeof hooks.config).toBe("function")
  })
})