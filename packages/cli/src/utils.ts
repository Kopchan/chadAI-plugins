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
 * Cross-platform `which`: scan PATH, honouring PATHEXT on Windows.
 *
 * This deliberately avoids a shell so a user's aliases cannot make detection
 * report a binary that the spawn-based installer cannot actually launch.
 */
export async function commandExists(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (command.includes("/") || command.includes("\\")) {
    return isExecutable(resolve(expandHome(command)))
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
    for (const extension of extensions) {
      const candidate = join(
        directory,
        process.platform === "win32" && !extname(command)
          ? `${command}${extension}`
          : command,
      )
      if (await isExecutable(candidate)) return true
    }
  }
  return false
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

/** Run a command, capture its output, and never reject for a non-zero exit. */
export async function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<RunCommandResult> {
  return new Promise((resolvePromise) => {
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let settled = false

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: process.platform === "win32",
      windowsHide: true,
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