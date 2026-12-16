import { readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { DEFAULT_BASE_URL } from "chadai-plugin-core"
import { isMap, isSeq, parse, parseDocument, type YAMLMap, type YAMLSeq } from "yaml"
import type { DetectResult, HarnessInstaller, InstallContext, InstallResult } from "./types.js"
import {
  atomicWriteFile,
  backupFile,
  commandExists,
  ensureDirectory,
  expandHome,
  fetchLatestNpmVersion,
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
  options: {
    baseUrl: string
    isDefaultBaseURL: boolean
    showLegacy: boolean
    backup?: boolean
    onBackup?: (path: string) => void
  },
): Promise<string> {
  const patchPath = join(profileDir, DSH_PATCH_FILENAME)
  const existing = (await readOptionalFile(patchPath)) ?? "[]\n"
  const next = updateDshPatchText(existing, options)
  await ensureDirectory(profileDir)
  if (options.backup !== false) {
    const backup = await backupFile(patchPath, "install")
    if (backup) options.onBackup?.(backup)
  }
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
export async function writeDshCredentials(
  home: string,
  token: string,
  options: { backup?: boolean; onBackup?: (path: string) => void } = {},
): Promise<string> {
  const credentialsPath = join(home, DSH_CREDENTIALS_FILENAME)
  const existing = (await readOptionalFile(credentialsPath)) ?? ""
  await ensureDirectory(home)
  if (options.backup !== false) {
    const backup = await backupFile(credentialsPath, "install")
    if (backup) options.onBackup?.(backup)
  }
  await atomicWriteFile(credentialsPath, updateDshCredentialsText(existing, token))
  return credentialsPath
}

/** Every patch file that may carry a chad route. */
async function dshPatchFiles(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): Promise<string[]> {
  const files = [join(dshHome(env, home), DSH_PATCH_FILENAME)]
  for (const profile of await listDshProfiles(env, home)) files.push(profile.patchPath)
  return files
}

/** Read the chad AI API key stored in DSH credentials. */
export async function readDshApiKey(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): Promise<string | undefined> {
  const credentialsPath = join(dshHome(env, home), DSH_CREDENTIALS_FILENAME)
  const text = await readOptionalFile(credentialsPath)
  if (!text) return undefined

  let refs: Record<string, unknown>
  try {
    const parsed = parse(text) as { refs?: Record<string, unknown> } | null
    refs = parsed?.refs && typeof parsed.refs === "object" ? parsed.refs : {}
  } catch {
    return undefined
  }

  const candidates = new Set<string>([DSH_API_KEY_REF])
  for (const file of await dshPatchFiles(env, home)) {
    const patch = await readOptionalFile(file)
    if (!patch) continue
    for (const match of patch.matchAll(/apiKeyEnv:\s*['"]?([A-Za-z_][A-Za-z0-9_]*)/g)) {
      if (match[1]) candidates.add(match[1])
    }
  }

  for (const ref of candidates) {
    const value = refs[ref]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

/** Find `llm-pi-ai` entries that still carry a static chad AI catalog. */
export async function findDshStaticCatalog(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): Promise<string[]> {
  const found: string[] = []
  for (const file of await dshPatchFiles(env, home)) {
    const text = await readOptionalFile(file)
    if (!text) continue
    try {
      const document = parseDocument(text)
      if (!isSeq(document.contents)) continue
      for (const item of document.contents.items) {
        if (!isMap(item) || String(item.get("id")) !== "llm-pi-ai") continue
        const config = item.get("config")
        const providers = isMap(config) ? config.get("providers") : undefined
        if (!isMap(providers)) continue
        const chadai = providers.get("chadai")
        if (!isMap(chadai)) continue
        const models = chadai.get("models")
        const size = isSeq(models) ? models.items.length : isMap(models) ? models.items.length : 0
        if (size > 0) found.push(`${file} (llm-pi-ai.providers.chadai)`)
      }
    } catch {
      // A broken patch is reported by preflight elsewhere.
    }
  }
  return found
}

/** Remove static chad AI providers left by chadai-connect, with backups. */
export async function removeDshStaticCatalog(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  backup = true,
): Promise<string[]> {
  const messages: string[] = []
  for (const file of await dshPatchFiles(env, home)) {
    const text = await readOptionalFile(file)
    if (!text) continue
    let next = text
    try {
      const document = parseDocument(text, { keepSourceTokens: true })
      if (!isSeq(document.contents)) continue
      let changed = false
      for (const item of document.contents.items) {
        if (!isMap(item) || String(item.get("id")) !== "llm-pi-ai") continue
        const config = item.get("config")
        const providers = isMap(config) ? config.get("providers") : undefined
        if (!isMap(providers)) continue
        const chadai = providers.get("chadai")
        if (!isMap(chadai)) continue
        const models = chadai.get("models")
        const size = isSeq(models) ? models.items.length : isMap(models) ? models.items.length : 0
        if (size === 0) continue
        providers.delete("chadai")
        changed = true
      }
      if (!changed) continue
      next = `${document.toString({ lineWidth: 0 }).trimEnd()}\n`
    } catch {
      continue
    }
    if (next === text) continue
    let backupPath: string | undefined
    if (backup) backupPath = await backupFile(file, "install")
    await atomicWriteFile(file, next)
    messages.push(
      `Статический провайдер chadai удалён из ${file}${backupPath ? ` (бэкап: ${backupPath})` : ""}`,
    )
  }
  return messages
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

/**
 * Resolve the newest published `dsh-chadai` version from the npm registry.
 *
 * DSH installs profiles with pnpm's `minimumReleaseAge` policy: a bare
 * `dsh plugin add dsh-chadai` picks the newest release older than the policy
 * window, so a fresh release would be skipped and an older one installed.
 * Pinning the exact version makes pnpm accept it and record the
 * `minimumReleaseAgeExclude` entry itself.
 */
export async function latestDshPluginVersion(
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  return fetchLatestNpmVersion(DSH_PLUGIN_NAME, fetchImpl)
}

/** Build the plugin specification pinned to `version`, or the bare name. */
export function dshPluginSpec(version?: string): string {
  return version ? `${DSH_PLUGIN_NAME}@${version}` : DSH_PLUGIN_NAME
}

/** Read the version installed into a profile, if the package is present. */
export async function readInstalledDshVersion(profileDir: string): Promise<string | undefined> {
  const manifest = await readOptionalFile(join(profileDir, "node_modules", DSH_PLUGIN_NAME, "package.json"))
  if (!manifest) return undefined
  try {
    const parsed = JSON.parse(manifest) as { version?: unknown }
    return typeof parsed.version === "string" ? parsed.version : undefined
  } catch {
    return undefined
  }
}

async function installIntoProfile(
  profile: DshProfile,
  version?: string,
): Promise<{ ok: boolean; output: string }> {
  const result = await runCommand("dsh", [
    "plugin",
    "--profile",
    profile.name,
    "add",
    dshPluginSpec(version),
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
  const backupPaths: string[] = []
  const dshFound = await commandExists("dsh")
  let profiles = await listDshProfiles()
  let target = primaryDshProfile(profiles)
  let installed = false
  let latestVersion: string | undefined

  if (context.dryRun) {
    if (!target) {
      return {
        ok: false,
        messages,
        warnings: ["Профиль DSH не найден; создайте его один раз через dsh --profile web"],
        configPaths: [],
      }
    }
    const existingPatch = (await readOptionalFile(target.patchPath)) ?? "[]\n"
    const nextPatch = updateDshPatchText(existingPatch, {
      baseUrl: context.baseUrl,
      isDefaultBaseURL: context.baseUrl.replace(/\/+$/, "") === DEFAULT_BASE_URL,
      showLegacy: context.showLegacy,
    })
    const credentialsPath = join(dshHome(), DSH_CREDENTIALS_FILENAME)
    const existingCredentials = (await readOptionalFile(credentialsPath)) ?? ""
    const nextCredentials = updateDshCredentialsText(existingCredentials, context.token)

    const latest = await latestDshPluginVersion()
    messages.push(
      `DSH профиль: ${target.name}`,
      `API ключ: ${nextCredentials !== existingCredentials ? "будет сохранён" : "уже сохранён"} в ${credentialsPath} (${DSH_API_KEY_REF})`,
      `Патч конфигурации: ${target.patchPath} (${nextPatch !== existingPatch ? "будет обновлён" : "без изменений"})`,
      `Плагин: ${dshPluginSpec(latest)} будет установлен через dsh plugin --profile ${target.name} add ${dshPluginSpec(latest)}`,
      "Режим --dry-run: файлы не изменены",
    )
    return {
      ok: true,
      messages,
      warnings,
      configPaths: [target.patchPath, credentialsPath],
    }
  }

  if (dshFound) {
    latestVersion = await latestDshPluginVersion()
    const latest = latestVersion
    const spec = dshPluginSpec(latest)
    if (target) {
      const result = await installIntoProfile(target, latest)
      installed = result.ok
      if (!result.ok) {
        warnings.push(`dsh plugin завершился с ошибкой: ${result.output}`)
      }
    } else {
      // The documented command omits --profile; try it first, then initialize
      // a shipped web/tui profile when the CLI requires one.
      const bare = await runCommand("dsh", ["plugin", "add", spec])
      installed = bare.ok
      if (!installed) {
        for (const name of ["web", "tui"]) {
          const initialized = await runCommand("dsh", [
            "plugin",
            "--profile",
            name,
            "add",
            spec,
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

  const credentialsPath = await writeDshCredentials(dshHome(), context.token, {
    backup: context.backup,
    onBackup: (path) => backupPaths.push(path),
  })
  const patchPath = await writeDshPatch(target.dir, {
    baseUrl: context.baseUrl,
    isDefaultBaseURL: context.baseUrl.replace(/\/+$/, "") === DEFAULT_BASE_URL,
    showLegacy: context.showLegacy,
    backup: context.backup,
    onBackup: (path) => backupPaths.push(path),
  })

  const installedVersion = await readInstalledDshVersion(target.dir)
  if (installed && latestVersion && installedVersion && installedVersion !== latestVersion) {
    warnings.push(
      `Установлена ${DSH_PLUGIN_NAME}@${installedVersion}, хотя последняя версия ${latestVersion}: DSH не применил обновление`,
    )
  }
  const pluginState = installed
    ? `${DSH_PLUGIN_NAME}${installedVersion ? `@${installedVersion}` : ""} установлен`
    : `${DSH_PLUGIN_NAME} (требуется установка)`

  messages.push(
    `DSH профиль: ${target.name}`,
    `API ключ сохранён в credentials: ${credentialsPath} (${DSH_API_KEY_REF})`,
    `Патч конфигурации: ${patchPath}`,
    `Плагин: ${pluginState}`,
  )

  return {
    ok: installed || !dshFound,
    messages,
    warnings,
    configPaths: [patchPath, credentialsPath],
    backupPaths,
  }
}

async function uninstallDsh(
  context: { dryRun?: boolean; backup?: boolean } = {},
): Promise<InstallResult> {
  const messages: string[] = []
  const warnings: string[] = []
  const backupPaths: string[] = []
  const profiles = await listDshProfiles()
  const files = [join(dshHome(), DSH_PATCH_FILENAME), ...profiles.map((profile) => profile.patchPath)]

  for (const file of [...new Set(files)]) {
    const text = await readOptionalFile(file)
    if (!text) continue
    let next = text
    try {
      const document = parseDocument(text, { keepSourceTokens: true })
      if (!isSeq(document.contents)) continue
      const sequence = document.contents as YAMLSeq
      let changed = false
      for (let index = sequence.items.length - 1; index >= 0; index -= 1) {
        const item = sequence.items[index]
        if (!isMap(item)) continue
        if (String(item.get("id")) === "chadai") {
          sequence.items.splice(index, 1)
          changed = true
          continue
        }
        const config = item.get("config")
        const providers = isMap(config) ? config.get("providers") : undefined
        if (isMap(providers) && providers.has("chadai")) {
          providers.delete("chadai")
          changed = true
        }
      }
      if (!changed) continue
      next = `${document.toString({ lineWidth: 0 }).trimEnd()}\n`
    } catch {
      continue
    }
    if (next === text) continue
    if (!context.dryRun) {
      if (context.backup !== false) {
        const backup = await backupFile(file, "uninstall")
        if (backup) backupPaths.push(backup)
      }
      await atomicWriteFile(file, next)
    }
    messages.push(`${context.dryRun ? "Будет удалён" : "Удалён"} блок chadai: ${file}`)
  }

  if (await commandExists("dsh")) {
    for (const profile of profiles) {
      if (context.dryRun) {
        messages.push(`Плагин будет удалён: dsh plugin --profile ${profile.name} remove ${DSH_PLUGIN_NAME}`)
        continue
      }
      const result = await runCommand("dsh", [
        "plugin",
        "--profile",
        profile.name,
        "remove",
        DSH_PLUGIN_NAME,
      ])
      if (result.ok) messages.push(`Плагин удалён из профиля ${profile.name}`)
      else warnings.push(`dsh plugin remove (${profile.name}): ${lastLine(result.stderr || result.stdout)}`)
    }
  } else {
    warnings.push(`CLI dsh не найден. Удалите плагин вручную: dsh plugin --profile <name> remove ${DSH_PLUGIN_NAME}`)
  }

  messages.push(`API ключ в ${join(dshHome(), DSH_CREDENTIALS_FILENAME)} оставлен без изменений`)
  if (context.dryRun) messages.push("Режим --dry-run: файлы не изменены")

  return {
    ok: warnings.length === 0,
    messages,
    warnings,
    configPaths: files,
    backupPaths,
  }
}

/** Registry entry for DeepSeek Harness. */
export const dshInstaller: HarnessInstaller = {
  id: "dsh",
  name: "DeepSeek Harness (DSH)",
  description: "dsh-chadai",
  detect: detectDsh,
  install: installDsh,
  findStaticCatalog: () => findDshStaticCatalog(),
  removeStaticCatalog: (backup?: boolean) => removeDshStaticCatalog(process.env, undefined, backup),
  uninstall: uninstallDsh,
}