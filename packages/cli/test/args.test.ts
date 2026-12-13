import { describe, expect, it } from "vitest"
import { parseArgs } from "../src/args.js"

describe("CLI arguments", () => {
  it("reads a positional token and a custom base URL", () => {
    const options = parseArgs(
      ["chad-argument", "--base-url", "https://proxy.example/v1/"],
      { PATH: process.env.PATH },
    )
    expect(options.token).toBe("chad-argument")
    expect(options.baseUrl).toBe("https://proxy.example/v1")
  })

  it("falls back to environment values and the default URL", () => {
    const options = parseArgs([], {
      PATH: process.env.PATH,
      CHADAI_API_KEY: "chad-env",
      CHADAI_BASE_URL: "https://env.example/api/v1",
    })
    expect(options.token).toBe("chad-env")
    expect(options.baseUrl).toBe("https://env.example/api/v1")
  })

  it("supports --help and --base-url=value", () => {
    const options = parseArgs(["--help", "--base-url=https://x.example/v1"], {
      PATH: process.env.PATH,
      CHADAI_API_KEY: "",
    })
    expect(options.help).toBe(true)
    expect(options.baseUrl).toBe("https://x.example/v1")
    expect(options.token).toBeUndefined()
  })

  it("accepts -t/--token, --programs and --no-tui", () => {
    const short = parseArgs(["-t", "chad-short", "--programs=opencode,dsh"], { PATH: "" })
    expect(short.token).toBe("chad-short")
    expect(short.programs).toEqual(["opencode", "dsh"])
    expect(short.noTui).toBe(false)

    // PowerShell splits `-t=<token>` into two arguments.
    const split = parseArgs(["-t=", "chad-split", "--programs=dsh"], { PATH: "" })
    expect(split.token).toBe("chad-split")

    const long = parseArgs(
      ["--token=chad-long", "--programs", "dsh,opencode", "--no-tui", "--no-legacy"],
      { PATH: "" },
    )
    expect(long.token).toBe("chad-long")
    expect(long.programs).toEqual(["dsh", "opencode"])
    expect(long.noTui).toBe(true)
    expect(long.showLegacy).toBe(false)
  })

  it("last legacy flag wins and duplicates are removed", () => {
    const options = parseArgs(
      ["--legacy", "--no-legacy", "--programs=opencode", "--programs=opencode,dsh"],
      { PATH: "" },
    )
    expect(options.showLegacy).toBe(false)
    expect(options.programs).toEqual(["opencode", "dsh"])
  })

  it("supports -v/--version", () => {
    expect(parseArgs(["-v"], { PATH: "" }).version).toBe(true)
    expect(parseArgs(["--version"], { PATH: "" }).version).toBe(true)
    expect(parseArgs([], { PATH: "" }).version).toBe(false)
  })

  it("treats a bare token flag as an explicit request for input", () => {
    for (const args of [["-t"], ["--token"], ["-t="], ["--token="]]) {
      const options = parseArgs(args, { PATH: "", CHADAI_API_KEY: "chad-env" })
      expect(options.token).toBeUndefined()
      expect(options.tokenExplicitEmpty).toBe(true)
    }
  })

  it("rejects malformed URLs and unknown flags", () => {
    expect(() => parseArgs(["--base-url", "not a url"], { PATH: "" })).toThrow()
    expect(() => parseArgs(["--wat"], { PATH: "" })).toThrow()
    expect(() => parseArgs(["--programs="], { PATH: "" })).toThrow()
  })
})