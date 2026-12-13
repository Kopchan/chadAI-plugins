import { createChadAIClient, createHarnessAdapter } from "chadai-plugin-core"

const client = createChadAIClient({
  apiKey: process.env.CHADAI_API_KEY,
  baseURL: "https://chadgpt.ru/api/v1",
})

const catalog = await client.load()
console.log(`active: ${catalog.active.length}, legacy: ${catalog.legacy.length}`)
for (const model of catalog.active.slice(0, 5)) {
  console.log(model.id, model.limit.context, model.cost.input, model.capabilities.reasoning)
}

// Example of the one-mapper adapter contract for a future harness.
const cline = createHarnessAdapter("cline", (loaded) => ({
  models: loaded.active.map((model) => ({
    id: model.id,
    name: model.name,
    contextWindow: model.limit.context,
    maxTokens: model.limit.output,
    supportsImages: model.modalities.input.includes("image"),
    supportsTools: model.capabilities.toolCall,
    inputPrice: model.cost.input,
    outputPrice: model.cost.output,
  })),
}))

console.log(await cline.load({ offline: true }))