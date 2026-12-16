/** Values every installer receives after the token is verified. */
export interface InstallContext {
  token: string
  baseUrl: string
  /** Register the legacy model group next to the active one. */
  showLegacy: boolean
  /** Compute and report changes without writing files. */
  dryRun?: boolean
  /** Create backups before replacing files. */
  backup?: boolean
}

/** Outcome of one harness installation. */
export interface InstallResult {
  ok: boolean
  messages: string[]
  warnings: string[]
  configPaths: string[]
  /** Backup files created while applying or removing the configuration. */
  backupPaths?: string[]
}

/** Result of checking whether a harness is present. */
export interface DetectResult {
  detected: boolean
  detail: string
}

/**
 * One harness adapter for the setup utility.
 *
 * Adding a new client means adding one object to the registry: detection plus
 * an install function that writes the client's own configuration format.
 */
export interface HarnessInstaller {
  id: string
  name: string
  description: string
  detect(): Promise<DetectResult>
  install(context: InstallContext): Promise<InstallResult>
  /** Static config left by chadai-connect, if any. */
  findStaticCatalog?(): Promise<string[]>
  /** Remove that static config and report what changed. */
  removeStaticCatalog?(backup?: boolean): Promise<string[]>
  /** Remove the plugin and the configuration this tool wrote. */
  uninstall?(context: { dryRun?: boolean; backup?: boolean }): Promise<InstallResult>
}

/** Parsed command-line options. */
export interface CliOptions {
  token?: string
  /** Where the token came from: CLI flag or environment. */
  tokenSource?: "cli" | "env"
  /** Bare `-t`/`--token`: ignore saved keys and ask interactively. */
  tokenExplicitEmpty?: boolean
  baseUrl: string
  help: boolean
  /** Print the package version and exit. */
  version: boolean
  /** Never ask questions; require token and programs up front. */
  noTui: boolean
  /** Compute and report planned changes without writing. */
  dryRun: boolean
  /** Remove plugins and their configuration instead of installing. */
  uninstall: boolean
  /** Create `.before-chadai.bak` backups (false for `--no-backup`). */
  backup: boolean
  /** Harness ids selected with `--programs`. */
  programs?: string[]
  /** `--legacy` / `--no-legacy`; undefined means ask in the TUI. */
  showLegacy?: boolean
}