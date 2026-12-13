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
  showLegacy: boolean
}): JsonObject {
  return {
    apiKey: options.token,
    ...(!options.isDefaultBaseURL ? { baseURL: options.baseUrl } : {}),
    showLegacy: options.showLegacy,
  }
}

/** Package spec of a plugin entry, if it has one. */
function pluginSpec(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry
  if (Array.isArray(entry) && typeof entry[0] === "string") return entry[0]
  if (isObject(entry) && typeof entry.package === "string") return entry.package
  return undefined
}

/**
 * Whether an entry is this plugin, including a local checkout such as
 * `C:/…/chadai-plugins/packages/opencode` left by an earlier install.
 */
function isOurPluginEntry(entry: unknown): boolean {
  const spec = pluginSpec(entry)
  if (!spec) return false
  const normalized = spec.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "")
  return normalized === OPENCODE_PLUGIN_NAME || normalized.endsWith("/packages/opencode")
}

/** Indexes of every entry that points at this plugin. */
function ourEntryIndexes(entries: readonly unknown[]): number[] {
  const indexes: number[] = []
  entries.forEach((entry, index) => {
    if (isOurPluginEntry(entry)) indexes.push(index)
  })
  return indexes
}

/** Remove duplicate entries, highest index first so earlier paths stay valid. */
function dropDuplicates(
  text: string,
  key: "plugin" | "plugins",
  indexes: readonly number[],
): string {
  let next = text
  for (const index of [...indexes.slice(1)].sort((a, b) => b - a)) {
    next = edit(next, [key, index], undefined)
  }
  return next
}

function updateV1(text: string, parsed: JsonObject, options: {
  token: string
  baseUrl: string
  isDefaultBaseURL: boolean
  showLegacy: boolean
}): string {
  let next = text
  const pluginEntry = [OPENCODE_PLUGIN_NAME, { showLegacy: options.showLegacy }]
  const existingPlugin = parsed.plugin

  if (!Array.isArray(existingPlugin)) {
    next = edit(next, ["plugin"], [pluginEntry])
  } else {
    const indexes = ourEntryIndexes(existingPlugin)
    const index = indexes[0]
    if (index === undefined) {
      next = edit(next, ["plugin", existingPlugin.length], pluginEntry)
    } else {
      const current = existingPlugin[index]
      if (typeof current === "string") {
        // A plain string cannot carry options, so upgrade it in place.
        next = edit(next, ["plugin", index], pluginEntry)
      } else if (Array.isArray(current)) {
        const currentOptions = isObject(current[1]) ? current[1] : {}
        next = edit(next, ["plugin", index], [
          OPENCODE_PLUGIN_NAME,
          { ...currentOptions, showLegacy: options.showLegacy },
        ])
      }
      next = dropDuplicates(next, "plugin", indexes)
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
  showLegacy: boolean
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

  const indexes = ourEntryIndexes(plugins)
  const index = indexes[0]
  if (index === undefined) {
    return edit(next, ["plugins", plugins.length], entry)
  }

  const current = plugins[index]
  if (isObject(current)) {
    const currentOptions = isObject(current.options) ? current.options : {}
    next = edit(next, ["plugins", index], {
      ...current,
      package: OPENCODE_PLUGIN_NAME,
      options: { ...currentOptions, ...entry.options },
    })
  } else {
    // A plain string or tuple cannot carry the token in V2, so replace it
    // with the object form while keeping its position and comments.
    next = edit(next, ["plugins", index], entry)
  }

  return dropDuplicates(next, "plugins", indexes)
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
  input: {
    token: string
    baseUrl: string
    isDefaultBaseURL: boolean
    showLegacy?: boolean
  },
  mode: OpenCodeConfigMode = "v1",
): string {
  const options = { ...input, showLegacy: input.showLegacy ?? true }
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
  options: {
    token: string
    baseUrl: string
    isDefaultBaseURL: boolean
    showLegacy?: boolean
  },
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
      showLegacy: context.showLegacy,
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
        ? `Плагин добавлен в plugins; API ключ передан в его options.apiKey, legacy: ${
            context.showLegacy ? "да" : "нет"
          }`
        : `API ключ записан в provider.chadai.options.apiKey, legacy: ${
            context.showLegacy ? "да" : "нет"
          }`,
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