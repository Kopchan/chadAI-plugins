import { defineConfig } from "tsup"

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "node",
  target: "node20",
  outDir: "dist",
  dts: false,
  clean: true,
  sourcemap: true,
  minify: false,
  splitting: false,
  treeshake: true,
  skipNodeModulesBundle: false,
  // Bundle the wizard's runtime dependencies so `npx chadai-setup` executes a
  // single file. The optional models.dev snapshot stays external because it is
  // a large optional fallback loaded only when the network is unavailable.
  noExternal: ["@clack/prompts", "open", "jsonc-parser", "chadai-plugin-core"],
  external: [
    "@opencode-ai/models",
    "@opencode-ai/models/snapshot",
    // yaml is CommonJS and uses `require('process')`; keeping it external lets
    // Node resolve its normal entrypoint while the rest stays bundled.
    "yaml",
  ],
  banner: {
    js: "#!/usr/bin/env node",
  },
})