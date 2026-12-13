import { join } from "node:path"
import { DEFAULT_BASE_URL } from "chadai-plugin-core"
import {
  applyEdits,
  modify,
  parse,
  printParseErrorCode,
  type FormattingOptions,
  type ParseError,
} from "jsonc-parser"
import type { DetectResult, HarnessInstaller, InstallContext, InstallResult } from "./types.js"
import {
  atomicWriteFile,
  commandExists,
  pathExists,
  readOptionalFile,
  resolveConfigHome,
  runCommand,
} from "./utils.js"

export const OPENCODE_PLUGIN_NAME = "opencode-chadai"
export type OpenCodeConfigMode = "v1" | "v2"

/** Read the installed OpenCode major version, if the binary is available. */
export async function detectOpenCodeMode(): Promise<OpenCodeConfigMode> {
  if (!(await commandExists("opencode"))) return "v2"
  const result = await runCommand("opencode", ["--version"], { timeoutMs: 10_000 })
  const match = `${result.stdout}\n${result.stderr}`.match(/(\d+)\.\d+\.\d+/)
  if (!match) return "v2"
  return Number(match[1]) >= 2 ? "v2" : "v1"
}

/** Formatting used for generated JSONC fragments. */
const FORMATTING: FormattingOptions = {
  insertSpaces: true,
  tabSize: 2,
  eol: "\n",
}

const INITIAL_CONFIG = `{
  "$schema": "https://opencode.ai/config.json"
}
`

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Resolve the OpenCode global config directory. */
export function openCodeConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  home?: string,
): string {
  return resolveConfigHome(env, home)
}

/**
 * Prefer an existing `opencode.jsonc`, then an existing `opencode.json`, then
 * create `opencode.jsonc`. Both formats are JSONC-compatible.
 */
export async function resolveOpenCodeConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  home?: string,
): Promise<string> {
  const directory = openCodeConfigDir(env, home)
  const jsonc = join(directory, "opencode.jsonc")
  const json = join(directory, "opencode.json")
  if (await pathExists(jsonc)) return jsonc
  if (await pathExists(json)) return json
  return jsonc
}

function parseConfig(text: string): JsonObject {
  const errors: ParseError[] = []
  const parsed = parse(text, errors, { allowTrailingComma: true }) as unknown
  if (errors.length > 0) {
    const first = errors[0]
    const code = first ? printParseErrorCode(first.error) : "invalid JSONC"
    const offset = first?.offset ?? 0
    throw new Error(`Не удалось разобрать OpenCode config (${code}, offset ${offset})`)
  }
  if (!isObject(parsed)) {
    throw new Error("Корень OpenCode config должен быть JSON-объектом")
  }
  return parsed
}

function edit(text: string, path: (string | number)[], value: unknown): string {
  return applyEdits(text, modify(text, path, value, { formattingOptions: FORMATTING }))
}

function pluginOptions(options: {
  token: string
  baseUrl: string
  isDefaultBaseURL: boolean
}): JsonObject {
  return {
    apiKey: options.token,
    ...(!options.isDefaultBaseURL ? { baseURL: options.baseUrl } : {}),
  }
}

function isOurPluginEntry(entry: unknown): boolean {
  return (
    entry === OPENCODE_PLUGIN_NAME ||
    (isObject(entry) && entry.package === OPENCODE_PLUGIN_NAME)
  )
}

function updateV1(text: string, parsed: JsonObject, options: {
  token: string
  baseUrl: string
  isDefaultBaseURL: boolean
}): string {
  let next = text
  const existingPlugin = parsed.plugin
  if (!Array.isArray(existingPlugin) || !existingPlugin.includes(OPENCODE_PLUGIN_NAME)) {
    if (Array.isArray(existingPlugin)) {
      // Append one element to preserve comments and any hand-written entries.
      next = edit(next, ["plugin", existingPlugin.length], OPENCODE_PLUGIN_NAME)
    } else {
      next = edit(next, ["plugin"], [OPENCODE_PLUGIN_NAME])
    }
  }

  const optionsValue = pluginOptions(options)
  const provider = parsed.provider
  const chadai = isObject(provider) ? provider.chadai : undefined

  if (!isObject(provider)) {
    next = edit(next, ["provider"], { chadai: { options: optionsValue } })
  } else if (!isObject(chadai)) {
    next = edit(next, ["provider", "chadai"], { options: optionsValue })
  } else if (!isObject(chadai.options)) {
    next = edit(next, ["provider", "chadai", "options"], optionsValue)
  } else {
    next = edit(next, ["provider", "chadai", "options", "apiKey"], options.token)
    if (!options.isDefaultBaseURL) {
      next = edit(next, ["provider", "chadai", "options", "baseURL"], options.baseUrl)
    }
  }
  return next
}

function updateV2(text: string, parsed: JsonObject, options: {
  token: string
  baseUrl: string
  isDefaultBaseURL: boolean
}): string {
  let next = text
  const plugins = parsed.plugins
  const entry = {
    package: OPENCODE_PLUGIN_NAME,
    options: pluginOptions(options),
  }

  if (!Array.isArray(plugins)) {
    return edit(next, ["plugins"], [entry])
  }

  const index = plugins.findIndex(isOurPluginEntry)
  if (index < 0) {
    return edit(next, ["plugins", plugins.length], entry)
  }

  const current = plugins[index]
  if (isObject(current)) {
    const currentOptions = current.options
    if (!isObject(currentOptions)) {
      return edit(next, ["plugins", index, "options"], entry.options)
    }
    next = edit(next, ["plugins", index, "options", "apiKey"], options.token)
    if (!options.isDefaultBaseURL) {
      next = edit(next, ["plugins", index, "options", "baseURL"], options.baseUrl)
    }
    return next
  }

  // A plain string entry cannot carry the token, so replace it with the
  // object form while keeping its position and all surrounding comments.
  return edit(next, ["plugins", index], entry)
}

/**
 * Update `opencode.jsonc` text while preserving comments.
 *
 * OpenCode V1 uses `plugin` + `provider`, while V2 uses `plugins` (object
 * entries with options) and provider transforms. The installer picks the right
 * shape for the installed major version.
 */
export function updateOpenCodeConfigText(
  text: string,
  options: { token: string; baseUrl: string; isDefaultBaseURL: boolean },
  mode: OpenCodeConfigMode = "v1",
): string {
  const parsed = parseConfig(text.trim() ? text : INITIAL_CONFIG)
  const next = mode === "v2" ? updateV2(text.trim() ? text : INITIAL_CONFIG, parsed, options) : updateV1(text.trim() ? text : INITIAL_CONFIG, parsed, options)
  return next.endsWith("\n") ? next : `${next}\n`
}

export interface OpenCodeWriteResult {
  path: string
  changed: boolean
}

/** Create or update the OpenCode config file. */
export async function writeOpenCodeConfig(
  options: { token: string; baseUrl: string; isDefaultBaseURL: boolean },
  env: NodeJS.ProcessEnv = process.env,
  home?: string,
  mode: OpenCodeConfigMode = "v1",
): Promise<OpenCodeWriteResult> {
  const configPath = await resolveOpenCodeConfigPath(env, home)
  const existing = await readOptionalFile(configPath)
  const text = existing ?? INITIAL_CONFIG
  const next = updateOpenCodeConfigText(text, options, mode)
  const changed = next !== text
  if (changed) await atomicWriteFile(configPath, next)
  return { path: configPath, changed }
}

async function detectOpenCode(): Promise<DetectResult> {
  const configPath = await resolveOpenCodeConfigPath()
  const configDir = openCodeConfigDir()
  const hasConfig = await pathExists(configDir)
  const hasBinary = await commandExists("opencode")
  const mode = await detectOpenCodeMode()
  if (hasConfig) {
    return { detected: true, detail: `конфиг ${configPath} (${mode})` }
  }
  if (hasBinary) {
    return { detected: true, detail: `бинарник opencode в PATH (${mode})` }
  }
  return { detected: false, detail: "не найден (~/.config/opencode или opencode)" }
}

async function installOpenCode(context: InstallContext): Promise<InstallResult> {
  const mode = await detectOpenCodeMode()
  const result = await writeOpenCodeConfig(
    {
      token: context.token,
      baseUrl: context.baseUrl,
      isDefaultBaseURL: context.baseUrl.replace(/\/+$/, "") === DEFAULT_BASE_URL,
    },
    process.env,
    undefined,
    mode,
  )
  return {
    ok: true,
    messages: [
      `OpenCode config: ${result.path} (${mode})`,
      `Плагин: ${OPENCODE_PLUGIN_NAME}`,
      mode === "v2"
        ? "Плагин добавлен в plugins; токен передан в его options.apiKey"
        : "Токен записан в provider.chadai.options.apiKey",
    ],
    warnings: result.changed ? [] : ["Конфиг уже содержал актуальные значения"],
    configPaths: [result.path],
  }
}

/** Registry entry for OpenCode. */
export const openCodeInstaller: HarnessInstaller = {
  id: "opencode",
  name: "OpenCode",
  description: "opencode-chadai",
  detect: detectOpenCode,
  install: installOpenCode,
}