import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "yaml"
import { afterEach, describe, expect, it } from "vitest"
import {
  DSH_PATCH_FILENAME,
  dshHome,
  listDshProfiles,
  primaryDshProfile,
  updateDshPatchText,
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
    showLegacy: false
- id: other
  config:
    untouched: true
`

describe("DSH profile patch", () => {
  it("adds credentials and enables legacy while preserving comments", () => {
    const output = updateDshPatchText(commented, {
      token: "chad-dsh-token",
      baseUrl: "https://custom.example/v1",
      isDefaultBaseURL: false,
    })

    expect(output).toContain("# profile patch")
    expect(output).toContain("# keep this comment")

    const patches = parse(output) as Array<{
      id: string
      config: { apiKey?: string; baseURL?: string; showLegacy?: boolean; untouched?: boolean }
    }>
    const chadai = patches.find((patch) => patch.id === "chadai")
    expect(chadai?.config.apiKey).toBe("chad-dsh-token")
    expect(chadai?.config.baseURL).toBe("https://custom.example/v1")
    expect(chadai?.config.showLegacy).toBe(true)
    expect(patches.find((patch) => patch.id === "other")?.config.untouched).toBe(true)
  })

  it("is idempotent and creates the patch row when missing", () => {
    const once = updateDshPatchText("- id: other\n  config:\n    untouched: true\n", {
      token: "chad-token",
      baseUrl: "https://chadgpt.ru/api/v1",
      isDefaultBaseURL: true,
    })
    const twice = updateDshPatchText(once, {
      token: "chad-token",
      baseUrl: "https://chadgpt.ru/api/v1",
      isDefaultBaseURL: true,
    })
    const patches = parse(twice) as Array<{
      id: string
      config: { apiKey?: string; baseURL?: string; showLegacy?: boolean }
    }>
    expect(patches.filter((patch) => patch.id === "chadai")).toHaveLength(1)
    expect(patches.find((patch) => patch.id === "chadai")?.config.apiKey).toBe("chad-token")
    expect(patches.find((patch) => patch.id === "chadai")?.config.baseURL).toBeUndefined()
  })

  it("writes the profile patch inside a temporary DSH home", async () => {
    const dir = await tempDir()
    const profileDir = join(dir, "profiles", "web")
    await mkdir(profileDir, { recursive: true })
    const patchPath = await writeDshPatch(profileDir, {
      token: "chad-file-token",
      baseUrl: "https://chadgpt.ru/api/v1",
      isDefaultBaseURL: true,
    })
    expect(patchPath).toBe(join(profileDir, DSH_PATCH_FILENAME))
    const text = await readFile(patchPath, "utf8")
    const patches = parse(text) as Array<{ id: string; config: { apiKey: string } }>
    expect(patches[0]?.id).toBe("chadai")
    expect(patches[0]?.config.apiKey).toBe("chad-file-token")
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