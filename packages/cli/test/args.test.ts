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

  it("rejects malformed URLs and unknown flags", () => {
    expect(() => parseArgs(["--base-url", "not a url"], { PATH: "" })).toThrow()
    expect(() => parseArgs(["--wat"], { PATH: "" })).toThrow()
  })
})