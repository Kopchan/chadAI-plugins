import { describe, expect, it } from "vitest"
import {
  compareVersions,
  outdatedVersionWarning,
  packageRunnerName,
  resolvePackageRunner,
  selfUpdateAvailable,
} from "../src/utils.js"

describe("compareVersions", () => {
  it("orders release versions by numeric parts", () => {
    expect(compareVersions("0.1.7", "0.1.6")).toBeGreaterThan(0)
    expect(compareVersions("0.1.6", "0.1.7")).toBeLessThan(0)
    expect(compareVersions("0.1.6", "0.1.6")).toBe(0)
    expect(compareVersions("0.2.0", "0.1.9")).toBeGreaterThan(0)
    expect(compareVersions("1.0.0", "0.9.9")).toBeGreaterThan(0)
  })

  it("treats a release as newer than its prereleases", () => {
    expect(compareVersions("0.2.0", "0.2.0-rc.2")).toBeGreaterThan(0)
    expect(compareVersions("0.2.0-rc.2", "0.2.0")).toBeLessThan(0)
    expect(compareVersions("0.2.0-rc.10", "0.2.0-rc.2")).toBeGreaterThan(0)
    expect(compareVersions("0.2.0-rc.2", "0.2.0-rc.2")).toBe(0)
  })
})
describe("selfUpdateAvailable", () => {
  it("offers only newer versions", () => {
    expect(selfUpdateAvailable("0.1.6", "0.1.7")).toBe(true)
    expect(selfUpdateAvailable("0.1.6", "0.1.6")).toBe(false)
    expect(selfUpdateAvailable("0.1.7", "0.1.6")).toBe(false)
    expect(selfUpdateAvailable("0.1.6", undefined)).toBe(false)
  })
})

describe("package runner detection", () => {
  it("maps each launcher to its update command", () => {
    expect(resolvePackageRunner({ npm_config_user_agent: "npm/10.9.0 node/v22.11.0 win32 x64" })).toEqual({
      command: "npx",
      prefix: ["--yes"],
    })
    expect(
      resolvePackageRunner({ npm_config_user_agent: "pnpm/10.26.0 npm/? node/v22.11.0 win32 x64" }),
    ).toEqual({ command: "pnpm", prefix: ["dlx"] })
    expect(
      resolvePackageRunner({ npm_config_user_agent: "yarn/4.9.1 npm/? node/v22.11.0 win32 x64" }),
    ).toEqual({ command: "yarn", prefix: ["dlx"] })
    expect(
      resolvePackageRunner({ npm_config_user_agent: "bun/1.2.21 npm/? node/v22.11.0 win32 x64" }),
    ).toEqual({ command: "bunx", prefix: [] })
    expect(resolvePackageRunner({})).toEqual({ command: "npx", prefix: ["--yes"] })
  })

  it("falls back to npm_execpath when the user agent is absent", () => {
    expect(resolvePackageRunner({ npm_execpath: "C:\\pnpm\\dist\\pnpm.cjs" }).command).toBe("pnpm")
    expect(resolvePackageRunner({ npm_execpath: "/usr/local/bin/yarn.js" }).command).toBe("yarn")
    expect(resolvePackageRunner({ npm_execpath: "/usr/local/bin/bun" }).command).toBe("bunx")
  })

  it("spells the launcher for help and hints", () => {
    expect(packageRunnerName({ npm_config_user_agent: "npm/10.9.0 node/v22.11.0" })).toBe("npx")
    expect(packageRunnerName({ npm_config_user_agent: "pnpm/10.26.0 node/v22.11.0" })).toBe(
      "pnpm dlx",
    )
    expect(packageRunnerName({ npm_config_user_agent: "yarn/4.9.1 node/v22.11.0" })).toBe(
      "yarn dlx",
    )
    expect(packageRunnerName({ npm_config_user_agent: "bun/1.2.21 node/v22.11.0" })).toBe("bunx")
  })
})

describe("outdatedVersionWarning", () => {
  it("prints a WARN line with the update command", () => {
    expect(outdatedVersionWarning("0.1.6", "0.1.7")).toBe(
      "WARN: используется chadai-setup 0.1.6, доступна 0.1.7 — обновите: npx chadai-setup@latest",
    )
    expect(outdatedVersionWarning("0.1.6", "0.1.7", "bunx")).toContain(
      "обновите: bunx chadai-setup@latest",
    )
    expect(outdatedVersionWarning("0.1.6", "0.1.7", "pnpm dlx")).toContain(
      "обновите: pnpm dlx chadai-setup@latest",
    )
  })
})
