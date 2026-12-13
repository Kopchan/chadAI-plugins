import { readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { DEFAULT_BASE_URL } from "chadai-plugin-core"
import { isMap, isSeq, parseDocument, type YAMLMap, type YAMLSeq } from "yaml"
import type { DetectResult, HarnessInstaller, InstallContext, InstallResult } from "./types.js"
import {
  atomicWriteFile,
  commandExists,
  ensureDirectory,
  expandHome,
  lastLine,
  pathExists,
  readOptionalFile,
  runCommand,
} from "./utils.js"

export const DSH_PLUGIN_NAME = "dsh-chadai"
export const DSH_PATCH_FILENAME = "cordis.patch.yml"
export const DSH_CREDENTIALS_FILENAME = ".credentials.yaml"
/** Credential reference the plugin resolves at runtime (`config.apiKeyEnv`). */
export const DSH_API_KEY_REF = "CHADAI_API_KEY"

export interface DshProfile {
  name: string
  dir: string
  patchPath: string
}

/** Resolve `$DSH_HOME` or `~/.dsh`. */
export function dshHome(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  const configured = env.DSH_HOME?.trim()
  return configured ? expandHome(configured, home) : join(home, ".dsh")
}

/** Resolve the directory holding DSH profiles. */
export function dshProfilesDir(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  return join(dshHome(env, home), "profiles")
}

/** List profiles that have a manifest or a user patch file. */
export async function listDshProfiles(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): Promise<DshProfile[]> {
  const root = dshProfilesDir(env, home)
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }

  const profiles: DshProfile[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    const patchPath = join(dir, DSH_PATCH_FILENAME)
    const hasPatch = await pathExists(patchPath)
    const hasManifest = await pathExists(join(dir, "package.json"))
    if (!hasPatch && !hasManifest) continue
    profiles.push({ name: entry.name, dir, patchPath })
  }
  profiles.sort((a, b) => a.name.localeCompare(b.name))
  return profiles
}

/** Pick the profile a user most likely runs: web, then tui, then desktop. */
export function primaryDshProfile(profiles: readonly DshProfile[]): DshProfile | undefined {
  for (const name of ["web", "tui", "desktop"]) {
    const found = profiles.find((profile) => profile.name.toLowerCase() === name)
    if (found) return found
  }
  return profiles[0]
}

/**
 * Update a profile's `cordis.patch.yml`.
 *
 * The plugin bundle inserts a row with id `chadai`; a profile patch targeting
 * that id replaces its whole config. YAML is edited as a Document so comments
 * and unrelated patches survive.
 *
 * The token is deliberately not written here: the plugin reads it through the
 * harness credential reference `CHADAI_API_KEY`.
 */
export function updateDshPatchText(
  text: string,
  options: { baseUrl: string; isDefaultBaseURL: boolean; showLegacy: boolean },
): string {
  const document = parseDocument(text.trim() ? text : "[]\n", { keepSourceTokens: true })
  if (document.errors.length > 0) {
    throw new Error(`Не удалось разобрать ${DSH_PATCH_FILENAME}: ${document.errors[0]?.message}`)
  }

  let root = document.contents
  if (!isSeq(root)) {
    root = document.createNode([]) as unknown as typeof root
    document.contents = root as never
  }
  const sequence = root as YAMLSeq

  let target: YAMLMap | undefined
  for (const item of sequence.items) {
    if (isMap(item) && item.get("id") === "chadai") {
      target = item
      break
    }
  }
  if (!target) {
    target = document.createNode({ id: "chadai", config: {} }) as YAMLMap
    sequence.add(target)
  }

  const existingConfig = target.get("config")
  const config = isMap(existingConfig)
    ? existingConfig
    : (document.createNode({}) as YAMLMap)
  if (!isMap(existingConfig)) target.set("config", config)

  // Migrate older installs that stored the key inline.
  config.delete("apiKey")
  config.set("apiKeyEnv", DSH_API_KEY_REF)
  if (options.isDefaultBaseURL) config.delete("baseURL")
  else config.set("baseURL", options.baseUrl)
  config.set("showLegacy", options.showLegacy)

  return `${document.toString({ lineWidth: 0 }).trimEnd()}\n`
}

/** Write the profile patch file atomically. */
export async function writeDshPatch(
  profileDir: string,
  options: { baseUrl: string; isDefaultBaseURL: boolean; showLegacy: boolean },
): Promise<string> {
  const patchPath = join(profileDir, DSH_PATCH_FILENAME)
  const existing = (await readOptionalFile(patchPath)) ?? "[]\n"
  const next = updateDshPatchText(existing, options)
  await ensureDirectory(profileDir)
  await atomicWriteFile(patchPath, next)
  return patchPath
}

/**
 * Store the token in `$DSH_HOME/.credentials.yaml` under `refs.CHADAI_API_KEY`.
 *
 * This is the same file the harness itself uses for credential references, so
 * the profile patch only carries the reference name. Other refs, records and
 * comments are preserved.
 */
export function updateDshCredentialsText(text: string, token: string): string {
  const document = parseDocument(text.trim() ? text : "version: 1\n", {
    keepSourceTokens: true,
  })
  if (document.errors.length > 0) {
    throw new Error(
      `Не удалось разобрать ${DSH_CREDENTIALS_FILENAME}: ${document.errors[0]?.message}`,
    )
  }

  let root: unknown = document.contents
  if (!isMap(root)) {
    const created = document.createNode({ version: 1 }) as YAMLMap
    document.contents = created as never
    root = created
  }
  const map = root as YAMLMap

  if (!map.has("version")) map.set("version", 1)
  const existingRefs = map.get("refs")
  const refs = isMap(existingRefs) ? existingRefs : (document.createNode({}) as YAMLMap)
  if (!isMap(existingRefs)) map.set("refs", refs)
  refs.set(DSH_API_KEY_REF, token)

  return `${document.toString({ lineWidth: 0 }).trimEnd()}\n`
}

/** Write the shared DSH credentials file atomically. */
export async function writeDshCredentials(home: string, token: string): Promise<string> {
  const credentialsPath = join(home, DSH_CREDENTIALS_FILENAME)
  const existing = (await readOptionalFile(credentialsPath)) ?? ""
  await ensureDirectory(home)
  await atomicWriteFile(credentialsPath, updateDshCredentialsText(existing, token))
  return credentialsPath
}

async function detectDsh(): Promise<DetectResult> {
  const profiles = await listDshProfiles()
  const hasBinary = await commandExists("dsh")
  if (profiles.length > 0) {
    return {
      detected: true,
      detail: `профили ${profiles.map((profile) => profile.name).join(", ")}`,
    }
  }
  if (hasBinary) return { detected: true, detail: "бинарник dsh в PATH" }
  return { detected: false, detail: "не найдены ~/.dsh/profiles или dsh" }
}

async function installIntoProfile(profile: DshProfile): Promise<{ ok: boolean; output: string }> {
  const result = await runCommand("dsh", [
    "plugin",
    "--profile",
    profile.name,
    "add",
    DSH_PLUGIN_NAME,
  ])
  return {
    ok: result.ok,
    output: result.timedOut
      ? "команда dsh plugin превысила таймаут"
      : lastLine(result.stderr || result.stdout) || `exit ${result.code ?? "?"}`,
  }
}

async function installDsh(context: InstallContext): Promise<InstallResult> {
  const messages: string[] = []
  const warnings: string[] = []
  const dshFound = await commandExists("dsh")
  let profiles = await listDshProfiles()
  let target = primaryDshProfile(profiles)
  let installed = false

  if (dshFound) {
    if (target) {
      const result = await installIntoProfile(target)
      installed = result.ok
      if (!result.ok) {
        warnings.push(`dsh plugin завершился с ошибкой: ${result.output}`)
      }
    } else {
      // The documented command omits --profile; try it first, then initialize
      // a shipped web/tui profile when the CLI requires one.
      const bare = await runCommand("dsh", ["plugin", "add", DSH_PLUGIN_NAME])
      installed = bare.ok
      if (!installed) {
        for (const name of ["web", "tui"]) {
          const initialized = await runCommand("dsh", [
            "plugin",
            "--profile",
            name,
            "add",
            DSH_PLUGIN_NAME,
          ])
          if (initialized.ok) {
            installed = true
            break
          }
        }
      }
      profiles = await listDshProfiles()
      target = primaryDshProfile(profiles)
      if (!installed) {
        warnings.push("Не удалось установить dsh-chadai автоматически")
      }
    }
  } else {
    warnings.push(
      `CLI dsh не найден. Установите плагин вручную: dsh plugin --profile ${
        target?.name ?? "web"
      } add ${DSH_PLUGIN_NAME}`,
    )
  }

  if (!target) {
    return {
      ok: false,
      messages,
      warnings: [
        ...warnings,
        "Профиль DSH не найден; создайте его один раз через dsh --profile web",
      ],
      configPaths: [],
    }
  }

  const credentialsPath = await writeDshCredentials(dshHome(), context.token)
  const patchPath = await writeDshPatch(target.dir, {
    baseUrl: context.baseUrl,
    isDefaultBaseURL: context.baseUrl.replace(/\/+$/, "") === DEFAULT_BASE_URL,
    showLegacy: context.showLegacy,
  })

  messages.push(
    `DSH профиль: ${target.name}`,
    `API ключ сохранён в credentials: ${credentialsPath} (${DSH_API_KEY_REF})`,
    `Патч конфигурации: ${patchPath}`,
    `Плагин: ${installed ? `${DSH_PLUGIN_NAME} установлен` : `${DSH_PLUGIN_NAME} (требуется установка)`}`,
  )

  return {
    ok: installed || !dshFound,
    messages,
    warnings,
    configPaths: [patchPath, credentialsPath],
  }
}

/** Registry entry for DeepSeek Harness. */
export const dshInstaller: HarnessInstaller = {
  id: "dsh",
  name: "DeepSeek Harness (DSH)",
  description: "dsh-chadai",
  detect: detectDsh,
  install: installDsh,
}