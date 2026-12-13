import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { parse } from "yaml"

/** Expand a leading `~` in `DSH_HOME`. */
function expandHome(value: string, home: string): string {
  if (value === "~") return home
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return join(home, value.slice(2))
  }
  return value
}

/** Resolve `$DSH_HOME/.credentials.yaml` (default `~/.dsh`). */
export function dshCredentialsPath(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  const configured = env.DSH_HOME?.trim()
  const root = configured ? expandHome(configured, home) : join(home, ".dsh")
  return join(root, ".credentials.yaml")
}

/**
 * Read a credential reference straight from the DSH credentials file.
 *
 * The harness exposes `ctx.credentials`, which is the primary source; this
 * fallback keeps the plugin working in hosts (or older harness builds) where
 * that service is not reachable from a third-party plugin.
 */
export function readCredentialRef(
  ref: string,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string | undefined {
  try {
    const text = readFileSync(dshCredentialsPath(env, home), "utf8")
    const document = parse(text) as { refs?: Record<string, unknown> } | null
    const value = document?.refs?.[ref]
    return typeof value === "string" && value.trim() ? value.trim() : undefined
  } catch {
    return undefined
  }
}