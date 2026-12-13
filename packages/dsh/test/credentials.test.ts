import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { dshCredentialsPath, readCredentialRef } from "../src/credentials.js"

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "chadai-dsh-creds-"))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("DSH credential references", () => {
  it("resolves a ref from $DSH_HOME/.credentials.yaml", async () => {
    const home = await tempDir()
    const dshHome = join(home, "dsh")
    await mkdir(dshHome, { recursive: true })
    await writeFile(
      join(dshHome, ".credentials.yaml"),
      "version: 1\nrefs:\n  CHADAI_API_KEY: chad-ref\n",
      "utf8",
    )

    const env = { ...process.env, DSH_HOME: dshHome }
    expect(dshCredentialsPath(env, home)).toBe(join(dshHome, ".credentials.yaml"))
    expect(readCredentialRef("CHADAI_API_KEY", env, home)).toBe("chad-ref")
    expect(readCredentialRef("MISSING", env, home)).toBeUndefined()
  })

  it("falls back to ~/.dsh and ignores a missing file", () => {
    const env = { ...process.env, DSH_HOME: "" }
    expect(dshCredentialsPath(env, "C:\\home")).toBe(join("C:\\home", ".dsh", ".credentials.yaml"))
    expect(readCredentialRef("CHADAI_API_KEY", env, "C:\\does-not-exist")).toBeUndefined()
  })
})