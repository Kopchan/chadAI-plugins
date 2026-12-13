import type { Plugin as V1Plugin, PluginInput, PluginOptions } from "@opencode-ai/plugin"
import { Plugin as V2Plugin } from "@opencode/plugin"
import { ChadAIOpenCodePlugin as v1Plugin } from "./v1.js"
import { setup } from "./v2.js"

export * from "./config.js"
export { applyCatalogToConfig, ChadAIOpenCodePlugin } from "./v1.js"
export {
  OPENCODE_V2_PACKAGE,
  setup as setupV2,
  toV2ModelInfo,
  toV2ProviderInfo,
} from "./v2.js"

/** V2 definition, useful when a host wants to mount it explicitly. */
export const ChadAIV2Plugin = V2Plugin.define({
  id: "chadai",
  setup,
})

/**
 * Universal plugin entrypoint.
 *
 * OpenCode V1 (1.18.29+) calls `server()` and receives the V1 `config` hook.
 * OpenCode V2 calls `setup(ctx)` and gets provider transforms. Keeping both on
 * one default export means the same npm package works in either generation.
 */
export const UniversalChadAIPlugin = {
  ...ChadAIV2Plugin,
  async server(input: PluginInput, options?: PluginOptions) {
    const factory = v1Plugin as V1Plugin
    return factory(input, options)
  },
}

export default UniversalChadAIPlugin