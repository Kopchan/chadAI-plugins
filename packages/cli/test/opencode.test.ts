import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "jsonc-parser"
import { afterEach, describe, expect, it } from "vitest"
import {
  OPENCODE_PLUGIN_NAME,
  findOpenCodeStaticCatalog,
  latestOpenCodePluginVersion,
  parseOpenCodePluginVersion,
  readOpenCodeApiKey,
  removeOpenCodeStaticCatalog,
  resolveOpenCodeConfigPath,
  updateOpenCodeConfigText,
  writeOpenCodeConfig,
} from "../src/opencode.js"

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "chadai-cli-opencode-"))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const commented = `{
  // top-level comment must survive
  "$schema": "https://opencode.ai/config.json",
  "plugin": [
    // keep this existing plugin
    "another-plugin"
  ],
  "provider": {
    // provider comment
    "chadai": {
      "options": {
        // do not lose this comment
        "apiKey": "chad-old"
      }
    }
  }
}
`

type V1Plugin = string | [string, { showLegacy?: boolean }]

function ourEntry(plugin: V1Plugin[]): V1Plugin | undefined {
  return plugin.find(
    (entry) => entry === OPENCODE_PLUGIN_NAME || (Array.isArray(entry) && entry[0] === OPENCODE_PLUGIN_NAME),
  )
}

describe("OpenCode JSONC update", () => {
  it("adds the plugin and token while preserving comments", () => {
    const output = updateOpenCodeConfigText(commented, {
      token: "chad-new-token",
      baseUrl: "https://custom.example/v1",
      isDefaultBaseURL: false,
    })

    expect(output).toContain("// top-level comment must survive")
    expect(output).toContain("// keep this existing plugin")
    expect(output).toContain("// provider comment")
    expect(output).toContain("// do not lose this comment")

    const errors: unknown[] = []
    const config = parse(output, errors, { allowTrailingComma: true }) as {
      plugin: V1Plugin[]
      provider: { chadai: { options: { apiKey: string; baseURL?: string } } }
    }
    expect(errors).toHaveLength(0)
    expect(config.plugin[0]).toBe("another-plugin")
    expect(ourEntry(config.plugin)).toEqual([OPENCODE_PLUGIN_NAME, { showLegacy: true }])
    expect(config.provider.chadai.options.apiKey).toBe("chad-new-token")
    expect(config.provider.chadai.options.baseURL).toBe("https://custom.example/v1")
  })

  it("honours --no-legacy and is idempotent", () => {
    const once = updateOpenCodeConfigText(
      commented,
      {
        token: "chad-new-token",
        baseUrl: "https://chadgpt.ru/api/v1",
        isDefaultBaseURL: true,
        showLegacy: false,
      },
      "v1",
    )
    const twice = updateOpenCodeConfigText(
      once,
      {
        token: "chad-new-token",
        baseUrl: "https://chadgpt.ru/api/v1",
        isDefaultBaseURL: true,
        showLegacy: false,
      },
      "v1",
    )
    const config = parse(twice) as {
      plugin: V1Plugin[]
      provider: { chadai: { options: { apiKey: string; baseURL?: string } } }
    }
    expect(config.plugin.filter((entry) => ourEntry([entry]))).toHaveLength(1)
    expect(ourEntry(config.plugin)).toEqual([OPENCODE_PLUGIN_NAME, { showLegacy: false }])
    expect(config.provider.chadai.options.apiKey).toBe("chad-new-token")
    expect(config.provider.chadai.options.baseURL).toBeUndefined()
  })

  it("keeps extra options of an existing V1 tuple", () => {
    const input = `{
      "plugin": [["opencode-chadai", { "modelsTtlMs": 1000, "showLegacy": true }]]
    }
    `
    const output = updateOpenCodeConfigText(
      input,
      { token: "chad-x", baseUrl: "https://chadgpt.ru/api/v1", isDefaultBaseURL: true, showLegacy: false },
      "v1",
    )
    const config = parse(output) as { plugin: Array<[string, Record<string, unknown>]> }
    expect(config.plugin[0]?.[1]).toEqual({ modelsTtlMs: 1000, showLegacy: false })
  })

  it("writes a V2 plugins entry without touching existing providers", () => {
    const input = `{
      // v2 config comment
      "plugins": ["another-plugin"],
      "providers": {
        "chadai3": { "name": "keep-me", "settings": { "baseURL": "https://x/v1" } }
      }
    }
    `
    const output = updateOpenCodeConfigText(
      input,
      { token: "chad-v2", baseUrl: "https://custom/v1", isDefaultBaseURL: false, showLegacy: true },
      "v2",
    )
    expect(output).toContain("// v2 config comment")
    const config = parse(output) as {
      plugins: Array<
        string | { package: string; options?: { apiKey?: string; baseURL?: string; showLegacy?: boolean } }
      >
      providers: { chadai3: { name: string } }
      provider?: unknown
      plugin?: unknown
    }
    expect(config.provider).toBeUndefined()
    expect(config.plugin).toBeUndefined()
    expect(config.providers.chadai3.name).toBe("keep-me")
    const ours = config.plugins.find(
      (entry) => typeof entry === "object" && entry.package === OPENCODE_PLUGIN_NAME,
    )
    expect(ours).toEqual({
      package: OPENCODE_PLUGIN_NAME,
      options: { apiKey: "chad-v2", baseURL: "https://custom/v1", showLegacy: true },
    })
    expect(config.plugins.filter((entry) => typeof entry === "object")).toHaveLength(1)
  })

  it("replaces a local checkout entry and removes duplicates in V2", () => {
    const input = `{
      "plugins": [
        { "package": "C:/repo/chadai-plugins/packages/opencode", "options": { "modelsTtlMs": 1000 } },
        { "package": "opencode-chadai", "options": { "showLegacy": true } }
      ]
    }
    `
    const output = updateOpenCodeConfigText(
      input,
      { token: "chad-dedupe", baseUrl: "https://chadgpt.ru/api/v1", isDefaultBaseURL: true, showLegacy: false },
      "v2",
    )
    const config = parse(output) as {
      plugins: Array<{ package: string; options: Record<string, unknown> }>
    }
    expect(config.plugins).toHaveLength(1)
    expect(config.plugins[0]?.package).toBe(OPENCODE_PLUGIN_NAME)
    expect(config.plugins[0]?.options.modelsTtlMs).toBe(1000)
    expect(config.plugins[0]?.options.apiKey).toBe("chad-dedupe")
    expect(config.plugins[0]?.options.showLegacy).toBe(false)
  })

  it("creates a valid config from an empty file", () => {
    const output = updateOpenCodeConfigText("", {
      token: "chad-token",
      baseUrl: "https://chadgpt.ru/api/v1",
      isDefaultBaseURL: true,
    })
    const config = parse(output) as {
      $schema: string
      plugin: V1Plugin[]
      provider: { chadai: { options: { apiKey: string } } }
    }
    expect(config.$schema).toBe("https://opencode.ai/config.json")
    expect(ourEntry(config.plugin)).toEqual([OPENCODE_PLUGIN_NAME, { showLegacy: true }])
    expect(config.provider.chadai.options.apiKey).toBe("chad-token")
  })

  it("edits a real file in a temporary directory and reuses opencode.json", async () => {
    const dir = await tempDir()
    const openCodeDir = join(dir, ".config", "opencode")
    const { mkdir } = await import("node:fs/promises")
    await mkdir(openCodeDir, { recursive: true })
    const jsonPath = join(openCodeDir, "opencode.json")
    await writeFile(jsonPath, '{\n  // comment\n  "plugin": []\n}\n', "utf8")

    const env = { ...process.env, XDG_CONFIG_HOME: "" }
    const resolved = await resolveOpenCodeConfigPath(env, dir)
    expect(resolved).toBe(jsonPath)

    const result = await writeOpenCodeConfig(
      {
        token: "chad-file",
        baseUrl: "https://chadgpt.ru/api/v1",
        isDefaultBaseURL: true,
        showLegacy: true,
      },
      env,
      dir,
    )
    expect(result.path).toBe(jsonPath)
    expect(result.changed).toBe(true)

    const { readFile } = await import("node:fs/promises")
    const written = await readFile(jsonPath, "utf8")
    expect(written).toContain("// comment")
    expect(ourEntry(parse(written).plugin as V1Plugin[])).toEqual([
      OPENCODE_PLUGIN_NAME,
      { showLegacy: true },
    ])
  })

  it("reads a saved API key and removes a static chadai provider", async () => {
    const dir = await tempDir()
    const openCodeDir = join(dir, ".config", "opencode")
    const { mkdir, readFile } = await import("node:fs/promises")
    await mkdir(openCodeDir, { recursive: true })
    const configPath = join(openCodeDir, "opencode.json")
    await writeFile(
      configPath,
      JSON.stringify(
        {
          plugins: [
            { package: OPENCODE_PLUGIN_NAME, options: { apiKey: "chad-saved" } },
          ],
          providers: {
            chadai: { name: "chad AI", models: { "gpt-6.3-astra": {} } },
          },
        },
        null,
        2,
      ),
    )

    const env = { ...process.env, XDG_CONFIG_HOME: "" }
    expect(await readOpenCodeApiKey(env, dir)).toBe("chad-saved")
    expect(await findOpenCodeStaticCatalog(env, dir)).toHaveLength(1)

    const messages = await removeOpenCodeStaticCatalog(env, dir)
    expect(messages).toHaveLength(1)
    const parsed = parse(await readFile(configPath, "utf8")) as {
      providers?: Record<string, unknown>
    }
    expect(parsed.providers?.chadai).toBeUndefined()
  })

  it("honours OPENCODE_CONFIG and OPENCODE_CONFIG_DIR", async () => {
    const dir = await tempDir()
    const explicitFile = join(dir, "custom.jsonc")
    expect(
      await resolveOpenCodeConfigPath(
        { ...process.env, OPENCODE_CONFIG: explicitFile, XDG_CONFIG_HOME: "" },
        dir,
      ),
    ).toBe(explicitFile)

    const explicitDir = join(dir, "explicit")
    const { mkdir } = await import("node:fs/promises")
    await mkdir(explicitDir, { recursive: true })
    const json = join(explicitDir, "opencode.json")
    await writeFile(json, "{}\n")
    expect(
      await resolveOpenCodeConfigPath(
        { ...process.env, OPENCODE_CONFIG_DIR: explicitDir, XDG_CONFIG_HOME: "" },
        dir,
      ),
    ).toBe(json)
  })
})
describe("OpenCode plugin version check", () => {
  it("parses the version from the plugin table", () => {
    const output = [
      "ID      VERSION  SOURCE",
      "chadai  0.1.5    opencode-chadai",
    ].join("\n")
    expect(parseOpenCodePluginVersion(output)).toBe("0.1.5")
    expect(parseOpenCodePluginVersion("nothing here")).toBeUndefined()
  })

  it("reads the published latest version and tolerates failures", async () => {
    const ok = (async () =>
      new Response(JSON.stringify({ version: "0.1.7" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch
    expect(await latestOpenCodePluginVersion(ok)).toBe("0.1.7")

    const broken = (async () => {
      throw new Error("offline")
    }) as unknown as typeof fetch
    expect(await latestOpenCodePluginVersion(broken)).toBeUndefined()
  })
})

describe("OpenCode backup reporting", () => {
  it("reports the config backup and stays silent for --no-backup", async () => {
    const dir = await tempDir()
    const configPath = join(dir, "opencode.json")
    await writeFile(configPath, "{}\n")
    const env = { ...process.env, OPENCODE_CONFIG: configPath }
    const options = {
      token: "chad-test",
      baseUrl: "https://chadgpt.ru/api/v1",
      isDefaultBaseURL: true,
    }

    const backups: string[] = []
    await writeOpenCodeConfig(
      { ...options, backup: true, onBackup: (path) => backups.push(path) },
      env,
      dir,
      "v2",
    )
    expect(backups).toEqual([`${configPath}.before-chadai.bak`])

    const none: string[] = []
    await writeOpenCodeConfig(
      { ...options, backup: false, onBackup: (path) => none.push(path) },
      env,
      dir,
      "v2",
    )
    expect(none).toEqual([])
  })
})
