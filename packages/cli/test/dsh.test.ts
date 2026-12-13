import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "yaml"
import { afterEach, describe, expect, it } from "vitest"
import {
  DSH_API_KEY_REF,
  DSH_CREDENTIALS_FILENAME,
  DSH_PATCH_FILENAME,
  dshHome,
  listDshProfiles,
  primaryDshProfile,
  updateDshCredentialsText,
  updateDshPatchText,
  writeDshCredentials,
  writeDshPatch,
} from "../src/dsh.js"

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "chadai-cli-dsh-"))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const commented = `# profile patch
- id: chadai
  config:
    # keep this comment
    apiKey: chad-inline-old
    showLegacy: false
- id: other
  config:
    untouched: true
`

describe("DSH profile patch", () => {
  it("stores a credential reference instead of the token and keeps comments", () => {
    const output = updateDshPatchText(commented, {
      baseUrl: "https://custom.example/v1",
      isDefaultBaseURL: false,
      showLegacy: true,
    })

    expect(output).toContain("# profile patch")
    expect(output).toContain("# keep this comment")
    expect(output).not.toContain("chad-inline-old")

    const patches = parse(output) as Array<{
      id: string
      config: {
        apiKey?: string
        apiKeyEnv?: string
        baseURL?: string
        showLegacy?: boolean
        untouched?: boolean
      }
    }>
    const chadai = patches.find((patch) => patch.id === "chadai")
    expect(chadai?.config.apiKey).toBeUndefined()
    expect(chadai?.config.apiKeyEnv).toBe(DSH_API_KEY_REF)
    expect(chadai?.config.baseURL).toBe("https://custom.example/v1")
    expect(chadai?.config.showLegacy).toBe(true)
    expect(patches.find((patch) => patch.id === "other")?.config.untouched).toBe(true)
  })

  it("is idempotent, creates the row and drops a stale base URL", () => {
    const once = updateDshPatchText(
      "- id: other\n  config:\n    untouched: true\n",
      {
        baseUrl: "https://chadgpt.ru/api/v1",
        isDefaultBaseURL: true,
        showLegacy: false,
      },
    )
    const twice = updateDshPatchText(once, {
      baseUrl: "https://chadgpt.ru/api/v1",
      isDefaultBaseURL: true,
      showLegacy: false,
    })
    const patches = parse(twice) as Array<{
      id: string
      config: { apiKey?: string; apiKeyEnv?: string; baseURL?: string; showLegacy?: boolean }
    }>
    expect(patches.filter((patch) => patch.id === "chadai")).toHaveLength(1)
    const chadai = patches.find((patch) => patch.id === "chadai")
    expect(chadai?.config.apiKey).toBeUndefined()
    expect(chadai?.config.apiKeyEnv).toBe(DSH_API_KEY_REF)
    expect(chadai?.config.baseURL).toBeUndefined()
    expect(chadai?.config.showLegacy).toBe(false)
  })

  it("writes the profile patch inside a temporary DSH home", async () => {
    const dir = await tempDir()
    const profileDir = join(dir, "profiles", "web")
    await mkdir(profileDir, { recursive: true })
    const patchPath = await writeDshPatch(profileDir, {
      baseUrl: "https://chadgpt.ru/api/v1",
      isDefaultBaseURL: true,
      showLegacy: true,
    })
    expect(patchPath).toBe(join(profileDir, DSH_PATCH_FILENAME))
    const text = await readFile(patchPath, "utf8")
    const patches = parse(text) as Array<{ id: string; config: { apiKeyEnv: string } }>
    expect(patches[0]?.id).toBe("chadai")
    expect(patches[0]?.config.apiKeyEnv).toBe(DSH_API_KEY_REF)
  })

  it("detects profiles under DSH_HOME and prefers web", async () => {
    const dir = await tempDir()
    const home = join(dir, "home")
    const dsh = join(dir, "custom-dsh")
    await mkdir(join(dsh, "profiles", "web"), { recursive: true })
    await mkdir(join(dsh, "profiles", "tui"), { recursive: true })
    await writeFile(join(dsh, "profiles", "web", "package.json"), "{}\n")
    await writeFile(join(dsh, "profiles", "tui", "package.json"), "{}\n")

    const profiles = await listDshProfiles({ ...process.env, DSH_HOME: dsh }, home)
    expect(profiles.map((profile) => profile.name)).toEqual(["tui", "web"])
    expect(primaryDshProfile(profiles)?.name).toBe("web")
    expect(dshHome({ ...process.env, DSH_HOME: dsh }, home)).toBe(dsh)
  })
})

describe("DSH credentials file", () => {
  const existing = `# shared secrets
version: 1
records:
  deepseek-account-platform/default:
    kind: grant
    payload:
      token: keep-me
refs:
  OTHER_KEY: other-value
`

  it("adds the chad AI reference and preserves other refs, records and comments", () => {
    const output = updateDshCredentialsText(existing, "chad-new-token")
    expect(output).toContain("# shared secrets")

    const credentials = parse(output) as {
      version: number
      records: Record<string, unknown>
      refs: Record<string, string>
    }
    expect(credentials.version).toBe(1)
    expect(credentials.records).toHaveProperty("deepseek-account-platform/default")
    expect(credentials.refs.OTHER_KEY).toBe("other-value")
    expect(credentials.refs[DSH_API_KEY_REF]).toBe("chad-new-token")
  })

  it("replaces an old value and creates the file content from scratch", async () => {
    const updated = updateDshCredentialsText(existing, "chad-second")
    expect(parse(updated).refs[DSH_API_KEY_REF]).toBe("chad-second")

    const created = parse(updateDshCredentialsText("", "chad-first")) as {
      version: number
      refs: Record<string, string>
    }
    expect(created.version).toBe(1)
    expect(created.refs[DSH_API_KEY_REF]).toBe("chad-first")

    const dir = await tempDir()
    const path = await writeDshCredentials(dir, "chad-file-token")
    expect(path).toBe(join(dir, DSH_CREDENTIALS_FILENAME))
    expect((await readFile(path, "utf8")).trim().length).toBeGreaterThan(0)
  })
})