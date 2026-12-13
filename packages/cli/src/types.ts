/** Values every installer receives after the token is verified. */
export interface InstallContext {
  token: string
  baseUrl: string
}

/** Outcome of one harness installation. */
export interface InstallResult {
  ok: boolean
  messages: string[]
  warnings: string[]
  configPaths: string[]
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
}

/** Parsed command-line options. */
export interface CliOptions {
  token?: string
  baseUrl: string
  help: boolean
}