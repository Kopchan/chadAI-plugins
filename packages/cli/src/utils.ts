import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { delimiter, dirname, extname, join, resolve } from "node:path"
import { homedir } from "node:os"
import { spawn } from "node:child_process"

/** Expand a leading `~` against the user's home directory. */
export function expandHome(value: string, home = homedir()): string {
  if (value === "~") return home
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return join(home, value.slice(2))
  }
  return value
}

/** Async existence check that never throws. */
export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** Check whether a path is an accessible executable. */
async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve a command to an absolute executable path, honouring PATH and
 * PATHEXT on Windows. Returns `undefined` when the command is not launchable.
 *
 * Resolving up front lets `runCommand` spawn without a shell, which keeps
 * arguments escaped and avoids Node's DEP0190 warning.
 */
export async function resolveCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  if (command.includes("/") || command.includes("\\")) {
    const absolute = resolve(expandHome(command))
    return (await isExecutable(absolute)) ? absolute : undefined
  }

  const pathValue = env.PATH ?? env.Path ?? ""
  const directories = pathValue.split(delimiter).filter(Boolean)
  const extensions =
    process.platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .filter(Boolean)
          .map((extension) => extension.toLowerCase())
      : [""]

  for (const directory of directories) {
    if (process.platform === "win32" && extname(command)) {
      const candidate = join(directory, command)
      if (await isExecutable(candidate)) return candidate
      continue
    }
    for (const extension of extensions) {
      const candidate = join(
        directory,
        process.platform === "win32" ? `${command}${extension}` : command,
      )
      if (await isExecutable(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * Cross-platform `which`: scan PATH, honouring PATHEXT on Windows.
 *
 * This deliberately avoids a shell so a user's aliases cannot make detection
 * report a binary that the spawn-based installer cannot actually launch.
 */
export async function commandExists(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return (await resolveCommand(command, env)) !== undefined
}

/** Read a UTF-8 file, returning `undefined` instead of throwing on absence. */
export async function readOptionalFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

/** Write a file atomically through a same-directory temporary file. */
export async function atomicWriteFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = join(
    dirname(path),
    `.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`,
  )
  try {
    await writeFile(temporary, content, { encoding: "utf8", mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    // Windows can reject rename over an existing file in rare antivirus or
    // file-lock situations. Fall back to a direct write; the content is tiny.
    if (process.platform === "win32") {
      await writeFile(path, content, { encoding: "utf8", mode: 0o600 })
      return
    }
    throw error
  }
}

/** Ensure a directory exists. */
export async function ensureDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
}

/**
 * Resolve OpenCode's global config directory.
 *
 * OpenCode documents `~/.config/opencode` on every platform; a non-empty
 * `XDG_CONFIG_HOME` takes precedence, matching the rest of the XDG family.
 */
export function resolveConfigHome(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  if (env.XDG_CONFIG_HOME?.trim()) {
    return join(env.XDG_CONFIG_HOME.trim(), "opencode")
  }
  return join(home, ".config", "opencode")
}

export interface RunCommandResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** Quote one argument for `cmd.exe /c` (batch-file launches only). */
function quoteForCmd(value: string): string {
  if (value === "") return '""'
  if (!/[\s"^&|<>()%!]/.test(value)) return value
  return `"${value.replace(/"/g, '""')}"`
}

/** Run a command, capture its output, and never reject for a non-zero exit. */
export async function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<RunCommandResult> {
  const env = options.env ?? process.env
  const resolved = await resolveCommand(command, env)
  if (!resolved) {
    return {
      ok: false,
      code: null,
      stdout: "",
      stderr: `команда не найдена: ${command}`,
      timedOut: false,
    }
  }

  // Batch files cannot be spawned directly on Windows: run them through
  // cmd.exe. `windowsVerbatimArguments` keeps Node from re-quoting the already
  // quoted command line (and avoids DEP0190, which only concerns `shell`).
  const isBatch = process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved)
  const file = isBatch ? env.ComSpec ?? process.env.ComSpec ?? "cmd.exe" : resolved
  const commandLine = `"${resolved}" ${args.map(quoteForCmd).join(" ")}`
  const spawnArgs = isBatch ? ["/d", "/s", "/c", `"${commandLine}"`] : args

  return new Promise((resolvePromise) => {
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let settled = false

    const child = spawn(file, spawnArgs, {
      cwd: options.cwd,
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: isBatch,
      stdio: ["ignore", "pipe", "pipe"],
    })

    const timeout = setTimeout(() => {
      timedOut = true
      child.kill()
    }, options.timeoutMs ?? 180_000)

    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolvePromise({ ok: code === 0, code, stdout, stderr, timedOut })
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8")
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8")
    })
    child.on("error", (error) => {
      stderr += error.message
      finish(null)
    })
    child.on("close", (code) => finish(code))
  })
}

/** Set the terminal tab/window title (OSC 0). */
export function setTerminalTitle(title: string): void {
  if (!process.stdout.isTTY) return
  process.stdout.write(`\x1b]0;${title}\x07`)
}

/**
 * Honour `NO_COLOR` by stripping SGR color sequences from stdout while keeping
 * cursor/clear sequences, which the interactive prompts still need.
 */
export function disableAnsiColors(): void {
  if (!process.env.NO_COLOR) return
  const write = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: unknown, ...args: unknown[]) => {
    if (typeof chunk === "string") {
      return write(chunk.replace(/\x1b\[[0-9;]*m/g, ""), ...(args as never[]))
    }
    return write(chunk as never, ...(args as never[]))
  }) as typeof process.stdout.write
}

/** Copy a file next to itself as a named `.bak`; returns the backup path. */
export async function backupFile(
  path: string,
  kind: "install" | "uninstall" = "install",
): Promise<string | undefined> {
  const text = await readOptionalFile(path)
  if (text === undefined) return undefined
  const suffix = kind === "uninstall" ? "before-chadai-uninstall" : "before-chadai"
  const backup = `${path}.${suffix}.bak`
  await atomicWriteFile(backup, text)
  return backup
}

/** Last non-empty line of a command output, capped for a summary. */
export function lastLine(value: string, max = 240): string {
  const lines = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const line = lines[lines.length - 1] ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** Error message helper. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether a newer published version should be offered to the user. */
export function selfUpdateAvailable(current: string, latest?: string): boolean {
  return Boolean(latest && compareVersions(latest, current) > 0)
}

/** Package manager used to relaunch the newer build. */
export interface PackageRunner {
  command: string
  prefix: string[]
}

/**
 * Detect which package manager launched this process.
 *
 * `npm_config_user_agent` is set by every runner (`npm`, `pnpm`, `yarn`, `bun`),
 * and `npm_execpath` names the launcher script. `pnpm` must be checked before
 * `npm` because its user agent string contains both names.
 */
export function resolvePackageRunner(env: NodeJS.ProcessEnv = process.env): PackageRunner {
  const userAgent = (env.npm_config_user_agent ?? "").toLowerCase()
  const execPath = (env.npm_execpath ?? "").toLowerCase()
  const launchedBy = (name: string): boolean =>
    new RegExp(`(^|\\s)${name}/`).test(userAgent) || execPath.includes(name)

  if (launchedBy("bun")) return { command: "bunx", prefix: [] }
  if (launchedBy("pnpm")) return { command: "pnpm", prefix: ["dlx"] }
  if (launchedBy("yarn")) return { command: "yarn", prefix: ["dlx"] }
  return { command: "npx", prefix: ["--yes"] }
}

/** Launcher spelling for help and hints, without install-only flags. */
export function packageRunnerName(env: NodeJS.ProcessEnv = process.env): string {
  const runner = resolvePackageRunner(env)
  if (runner.command === "npx") return "npx"
  return [runner.command, ...runner.prefix].join(" ")
}

/** Warning line printed by non-interactive runs that use an older build. */
export function outdatedVersionWarning(
  current: string,
  latest: string,
  launcher = "npx",
): string {
  return `WARN: используется chadai-setup ${current}, доступна ${latest} — обновите: ${launcher} chadai-setup@latest`
}

/** Compare two semver-like versions; returns <0, 0 or >0. */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string): { core: number[]; pre: string[] | undefined } => {
    const cleaned = value.trim().replace(/^v/, "").split("+")[0] ?? ""
    const dash = cleaned.indexOf("-")
    return {
      core: (dash >= 0 ? cleaned.slice(0, dash) : cleaned).split(".").map(Number),
      pre: dash >= 0 ? cleaned.slice(dash + 1).split(".") : undefined,
    }
  }
  const a = parse(left)
  const b = parse(right)
  const length = Math.max(a.core.length, b.core.length, 3)
  for (let index = 0; index < length; index += 1) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (Number.isNaN(diff)) continue
    if (diff !== 0) return diff
  }
  if (a.pre === undefined && b.pre === undefined) return 0
  if (a.pre === undefined) return 1
  if (b.pre === undefined) return -1
  const preLength = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < preLength; index += 1) {
    const x = a.pre[index]
    const y = b.pre[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) {
      const diff = Number(x) - Number(y)
      if (diff !== 0) return diff
    } else if (xNumeric) {
      return -1
    } else if (yNumeric) {
      return 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/** Run a command attached to the current terminal (inherits stdio). */
export async function runInteractiveCommand(
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv } = {},
): Promise<number | null> {
  const env = options.env ?? process.env
  const resolved = await resolveCommand(command, env)
  if (!resolved) return null
  const isBatch = process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved)
  const file = isBatch ? env.ComSpec ?? process.env.ComSpec ?? "cmd.exe" : resolved
  const commandLine = `"${resolved}" ${args.map(quoteForCmd).join(" ")}`
  const spawnArgs = isBatch ? ["/d", "/s", "/c", `"${commandLine}"`] : args

  return new Promise((resolvePromise) => {
    let settled = false
    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      resolvePromise(code)
    }
    const child = spawn(file, spawnArgs, {
      env,
      shell: false,
      windowsVerbatimArguments: isBatch,
      stdio: "inherit",
    })
    child.on("error", () => finish(null))
    child.on("close", (code) => finish(code))
  })
}

/**
 * Read the newest published version of an npm package.
 *
 * Plugin managers often install through pnpm's `minimumReleaseAge` policy,
 * which skips fresh releases unless the exact version is requested, so callers
 * pin the returned version instead of passing the bare package name.
 */
export async function fetchLatestNpmVersion(
  packageName: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<string | undefined> {
  const encoded = packageName.startsWith("@")
    ? `@${encodeURIComponent(packageName.slice(1))}`
    : encodeURIComponent(packageName)
  try {
    const response = await fetchImpl(`https://registry.npmjs.org/${encoded}/latest`, {
      headers: { "cache-control": "no-cache", pragma: "no-cache" },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return undefined
    const body = (await response.json()) as { version?: unknown }
    return typeof body.version === "string" && body.version.trim()
      ? body.version.trim()
      : undefined
  } catch {
    return undefined
  }
}