import { Model, Provider } from "@opencode/plugin"
import type { Plugin } from "@opencode/plugin"
import {
  buildProviderSpecs,
  createChadAIClient,
  effectiveBaseURL,
  errorMessage,
  resolveApiKey,
  type ProviderModelSpec,
  type ProviderSpec,
} from "chadai-plugin-core"
import { catalogConfig } from "./catalog.js"
import { parseOpenCodeOptions } from "./config.js"

/** V2 package name for OpenAI-compatible providers. */
export const OPENCODE_V2_PACKAGE = "@opencode/ai/providers/openai-compatible"

/** Map one harness-neutral provider spec to OpenCode V2 `Provider.Info`. */
export function toV2ProviderInfo(spec: ProviderSpec): Provider.Info {
  const id = Provider.ID.make(spec.id)
  return {
    ...Provider.Info.empty(id),
    name: spec.name,
    activation: "enabled",
    package: OPENCODE_V2_PACKAGE,
    settings: {
      baseURL: spec.baseURL,
      ...(spec.apiKey ? { apiKey: spec.apiKey } : {}),
      ...(spec.headers ? { headers: spec.headers } : {}),
    },
  } as Provider.Info
}

/** Map one harness-neutral model spec to OpenCode V2 `Model.Info`. */
export function toV2ModelInfo(
  model: ProviderModelSpec,
  providerID: string,
): Model.Info {
  const id = Model.ID.make(model.id)
  const base = Model.Info.default(Provider.ID.make(providerID), id)
  const variants = model.reasoning.supported
    ? model.reasoning.efforts.map((effort) => ({
        id: Model.VariantID.make(effort),
        settings: { reasoningEffort: effort },
      }))
    : []
  return {
    ...base,
    // OpenCode V2's picker keeps only the newest model per provider+family.
    // Without a family every model collapses into one row. A per-model family
    // deliberately keeps the complete chad AI catalog visible.
    family: model.id,
    name: model.name,
    type: "chat",
    capabilities: {
      ...base.capabilities,
      tools: model.capabilities.toolCall,
      input: model.modalities.input,
      output: model.modalities.output,
      temperature: model.capabilities.temperature,
      ...(model.reasoning.supported
        ? {
            reasoning: {
              supported: true,
              ...(model.reasoning.toggle ? { toggle: true } : {}),
              ...(model.reasoning.efforts.length > 0
                ? { effort: model.reasoning.efforts }
                : {}),
            },
          }
        : {}),
    },
    variants,
    cost: [
      {
        input: model.cost.input,
        output: model.cost.output,
        cache: {
          read: model.cost.cacheRead,
          write: model.cost.cacheWrite,
        },
      },
    ],
    time: {
      released: Date.now(),
    },
    status: "active",
    enabled: true,
    limit: {
      context: model.limit.context,
      output: model.limit.output,
      ...(model.limit.input ? { input: model.limit.input } : {}),
    },
  } as unknown as Model.Info
}

/**
 * OpenCode V2 setup hook.
 *
 * V2 has no mutable global config hook. Providers are contributed through
 * `ctx.provider.transform`; this is why a V1-only plugin loaded successfully
 * but never appeared in the V2 model picker.
 */
export async function setup(ctx: Plugin.Context): Promise<void> {
  // A V1 host may still call the V2 `setup` member because the universal
  // default export exposes both. Its context has no `provider` domain, so
  // treat that as "this is not a V2 host" and let `server()` do the work.
  const provider = (ctx as unknown as {
    provider?: { transform?: unknown }
  }).provider
  if (!provider || typeof provider.transform !== "function") return

  const options = parseOpenCodeOptions((ctx.options ?? {}) as Record<string, unknown>)
  try {
    const catalog = await createChadAIClient(catalogConfig(options)).load()
    const specs = buildProviderSpecs(catalog, {
      baseURL: effectiveBaseURL(options),
      ...(resolveApiKey(options) ? { apiKey: resolveApiKey(options) } : {}),
      showLegacy: options.showLegacy ?? true,
      includeNonChat: options.includeNonChat ?? false,
      activeProviderID: options.providerID,
      activeProviderName: options.providerName,
      legacyProviderID: options.legacyProviderID,
      legacyProviderName: options.legacyProviderName,
    })

    await ctx.provider.transform((editor) => {
      for (const spec of specs) {
        const info = toV2ProviderInfo(spec)
        const models = spec.models.map((model) => toV2ModelInfo(model, spec.id))
        if (editor.get(spec.id)) {
          editor.update(spec.id, (provider) => {
            Object.assign(provider, info)
          })
          editor.models.set(spec.id, models)
        } else {
          editor.add({ info, models })
        }
      }
    })

    if (catalog.meta.warnings.length > 0) {
      console.warn(`[opencode-chadai] ${catalog.meta.warnings.join("; ")}`)
    }
  } catch (error) {
    console.warn(`[opencode-chadai] V2 setup failed: ${errorMessage(error)}`)
  }
}