import type { Model } from "@earendil-works/pi-ai"
import { isChatModel } from "chadai-plugin-core"
import type { NormalizedCatalog, NormalizedModel } from "chadai-plugin-core"

/** Convert normalized modalities to pi-ai's chat input vocabulary. */
function piInput(model: NormalizedModel): Array<"text" | "image"> {
  const input: Array<"text" | "image"> = ["text"]
  if (model.modalities.input.some((item) => item === "image" || item === "pdf")) {
    input.push("image")
  }
  return input
}

/** Map one normalized model to the pi-ai model record DSH stores in a route. */
export function toPiModel(
  model: NormalizedModel,
  providerID: string,
  baseURL: string,
): Model<"openai-completions"> {
  const contextWindow = Math.max(1, model.limit.context)
  const maxTokens = Math.max(1, Math.min(model.limit.output, contextWindow))
  // A `-thinking` id means the gateway always reasons for this model, even
  // when metadata does not flag it. Without this, DSH would offer only `off`
  // for a thinking model while its non-thinking sibling offers full efforts.
  const thinkingVariant = /(?:^|[-_])thinking(?:$|[-_])/i.test(model.id)
  const reasoning = model.capabilities.reasoning || thinkingVariant

  return {
    id: model.id,
    name: model.name,
    provider: providerID,
    baseUrl: baseURL,
    api: "openai-completions",
    input: piInput(model),
    reasoning,
    cost: {
      input: model.cost.input,
      output: model.cost.output,
      cacheRead: model.cost.cacheRead,
      cacheWrite: model.cost.cacheWrite,
    },
    contextWindow,
    maxTokens,
    ...(thinkingVariant ? { thinkingLevelMap: { off: null } } : {}),
    ...(reasoning
      ? {
          compat: {
            // chad AI speaks the OpenAI chat-completions dialect and forwards
            // reasoning effort for reasoning-capable models.
            supportsReasoningEffort: true,
            thinkingFormat: "openai" as const,
            maxTokensField: "max_tokens" as const,
          },
        }
      : {}),
  }
}

/** Select and map the models for one route. */
export function mapRouteModels(
  catalog: NormalizedCatalog,
  options: { legacy: boolean; includeNonChat?: boolean; providerID: string; baseURL: string },
): Model<"openai-completions">[] {
  const source = options.legacy ? catalog.legacy : catalog.active
  return source
    .filter((model) => options.includeNonChat === true || isChatModel(model))
    .map((model) => toPiModel(model, options.providerID, options.baseURL))
}