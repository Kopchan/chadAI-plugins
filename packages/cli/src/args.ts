import { DEFAULT_BASE_URL, KEY_PAGE_URL } from "chadai-plugin-core"
import type { CliOptions } from "./types.js"

/** Human-readable usage text. */
export const USAGE = `
chadai-setup [token] [--base-url <url>]

  token                 API-токен chad AI (chad-…). Если не указан,
                        берётся из CHADAI_API_KEY или запрашивается в TUI.
  --base-url <url>      Base URL API. По умолчанию ${DEFAULT_BASE_URL}
  -h, --help            Показать эту справку

Ключ можно получить на ${KEY_PAGE_URL}
`.trim()

function normalizeBaseURL(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "")
  if (!trimmed) return DEFAULT_BASE_URL
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Некорректный base URL: ${value}`)
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Base URL должен начинаться с http:// или https://: ${value}`)
  }
  return trimmed
}

/**
 * Parse `npx chadai-setup [token] [--base-url <url>]`.
 *
 * Environment precedence: explicit flag > `CHADAI_API_KEY`/`CHADAI_BASE_URL`
 * > built-in defaults. A positional token argument wins over the environment.
 */
export function parseArgs(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): CliOptions {
  let token: string | undefined
  let baseUrl = env.CHADAI_BASE_URL?.trim() || DEFAULT_BASE_URL
  let help = false

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === undefined) continue

    if (argument === "-h" || argument === "--help") {
      help = true
      continue
    }

    if (argument === "--base-url") {
      const value = argv[index + 1]
      if (!value) throw new Error("--base-url требует значение")
      baseUrl = value
      index += 1
      continue
    }

    if (argument.startsWith("--base-url=")) {
      baseUrl = argument.slice("--base-url=".length)
      continue
    }

    if (argument.startsWith("-")) {
      throw new Error(`Неизвестная опция: ${argument}`)
    }

    if (token === undefined) {
      token = argument
      continue
    }

    throw new Error(`Лишний аргумент: ${argument}`)
  }

  const environmentToken = env.CHADAI_API_KEY?.trim()
  return {
    ...(token?.trim() ? { token: token.trim() } : environmentToken ? { token: environmentToken } : {}),
    baseUrl: normalizeBaseURL(baseUrl),
    help,
  }
}