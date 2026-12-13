import type { Config, Plugin, PluginOptions } from "@opencode-ai/plugin"
import { createChadAIClient, createFallbackCatalog, errorMessage } from "chadai-plugin-core"
import {
  applyOpenCodeConfig,
  createOpenCodeProviderConfig,
  parseOpenCodeOptions,
  type MutableOpenCodeConfig,
  type OpenCodeChadAIOptions,
} from "./config.js"
import { catalogConfig } from "./catalog.js"
import type { NormalizedCatalog } from "chadai-plugin-core"

/** Apply a loaded catalog to OpenCode's mutable V1 config object. */
export function applyCatalogToConfig(
  target: MutableOpenCodeConfig,
  catalog: NormalizedCatalog,
  options: OpenCodeChadAIOptions = {},
): MutableOpenCodeConfig {
  return applyOpenCodeConfig(target, createOpenCodeProviderConfig(catalog, options))
}

/**
 * OpenCode V1 plugin factory.
 *
 * The `config` hook loads the catalog once per config resolution and writes
 * both providers:
 *   - `chadai`        -> chad AI
 *   - `chadai-legacy` -> chad AI (Legacy)
 *
 * Failures are non-fatal: the bundled catalog is applied instead, so a broken
 * gateway or models.dev outage never prevents OpenCode from starting.
 */
export const ChadAIOpenCodePlugin: Plugin = async (
  _input,
  rawOptions: PluginOptions = {},
) => {
  const options = parseOpenCodeOptions(rawOptions)

  return {
    config: async (config: Config): Promise<void> => {
      const target = config as MutableOpenCodeConfig
      try {
        const client = createChadAIClient(catalogConfig(options))
        const catalog = await client.load()
        applyCatalogToConfig(target, catalog, options)
        if (catalog.meta.warnings.length > 0) {
          console.warn(`[opencode-chadai] ${catalog.meta.warnings.join("; ")}`)
        }
      } catch (error) {
        try {
          applyCatalogToConfig(target, createFallbackCatalog(), options)
        } catch (fallbackError) {
          console.error(
            `[opencode-chadai] could not configure providers: ${errorMessage(error)}; fallback failed: ${errorMessage(fallbackError)}`,
          )
        }
      }
    },
  }
}

export default ChadAIOpenCodePlugin