import { defineConfig } from "tsup"

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node20",
  platform: "node",
  outDir: "lib",
  dts: true,
  clean: true,
  sourcemap: true,
  splitting: false,
  treeshake: true,
  // Keep the DSH plugin self-contained: a profile install must not need to
  // resolve our workspace core from the public registry.
  noExternal: ["chadai-plugin-core"],
  external: [
    "@opencode-ai/models",
    "@opencode-ai/models/snapshot",
    "@deepseek-ai/cordis",
    "@deepseek-ai/dsh-llm",
    "@deepseek-ai/dsh-llm-pi-ai",
    "@deepseek-ai/schemastery",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-ai/api/openai-completions.lazy",
    "yaml",
  ],
})