import type { Context } from "@deepseek-ai/cordis"
import { resolveRetryPolicy } from "@deepseek-ai/dsh-llm"
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from "@deepseek-ai/dsh-llm-pi-ai"
import { createProvider } from "@earendil-works/pi-ai"
import type {
  AuthContext,
  Credential,
  CredentialInfo,
  CredentialStore,
  Provider,
  ProviderAuth,
} from "@earendil-works/pi-ai"
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy"
import {
  createChadAIClient,
  createFallbackCatalog,
  effectiveBaseURL,
  errorMessage,
  resolveApiKey,
  type ChadAIConfig,
  type NormalizedCatalog,
} from "chadai-plugin-core"
import { homedir } from "node:os"
import { resolve as resolvePath } from "node:path"
import { access } from "node:fs/promises"
import { Config, type ChadAIDshConfig } from "./config.js"
import { mapRouteModels } from "./mapper.js"

export { Config } from "./config.js"
export type { ChadAIDshConfig } from "./config.js"
export { mapRouteModels, toPiModel } from "./mapper.js"

export const name = "chadai"
export const inject = ["llm"]

const API_KEY_ENV = "CHADAI_API_KEY"

/** The DSH seam this plugin needs. Kept structural so tests can mount it. */
export interface ChadAIDshContext {
  llm: {
    registerAdapter(providerIDs: string[], adapter: PiAiAdapter): void
  }
  get?: <T = unknown>(name: string) => T | undefined
}

/** Credential store standing in for the harness one; keys are read live. */
class EphemeralCredentialStore implements CredentialStore {
  async read(): Promise<Credential | undefined> {
    return undefined
  }

  async list(): Promise<readonly CredentialInfo[]> {
    return []
  }

  async modify(
    _providerId: string,
    update: (current: Credential | undefined) => Promise<Credential | undefined>,
  ): Promise<Credential | undefined> {
    return update(undefined)
  }

  async delete(): Promise<void> {
    // No persisted credentials are owned by this plugin.
  }
}

const AUTH_CONTEXT: AuthContext = {
  async env(name: string): Promise<string | undefined> {
    return process.env[name]
  },
  async fileExists(path: string): Promise<boolean> {
    const expanded =
      path === "~" || path.startsWith("~/") || path.startsWith("~\\")
        ? resolvePath(homedir(), path.slice(1).replace(/^[/\\]/, ""))
        : path
    try {
      await access(expanded)
      return true
    } catch {
      return false
    }
  },
}

function buildProviderAuth(getKey: () => string | undefined): ProviderAuth {
  return {
    apiKey: {
      name: "chad AI API key",
      async check() {
        return getKey()
          ? { type: "api_key", source: API_KEY_ENV }
          : undefined
      },
      async resolve() {
        const apiKey = getKey()
        return apiKey
          ? { auth: { apiKey }, source: API_KEY_ENV }
          : undefined
      },
    },
  }
}

interface LiveModels {
  current: ReturnType<typeof mapRouteModels>
}

/** Build one pi-ai provider whose model list can be swapped after a refresh. */
function buildDynamicProvider(
  id: string,
  displayName: string,
  baseURL: string,
  live: LiveModels,
  getKey: () => string | undefined,
): Provider {
  const base = createProvider({
    id,
    name: displayName,
    baseUrl: baseURL,
    auth: buildProviderAuth(getKey),
    models: live.current,
    api: { "openai-completions": openAICompletionsApi() },
  })

  const provider: Provider = {
    ...base,
    getModels: () => live.current,
  }
  return provider
}

/** Translate plugin settings into core client options. */
function toCoreConfig(config: ChadAIDshConfig): ChadAIConfig {
  return {
    ...(config.apiKey?.trim() ? { apiKey: config.apiKey.trim() } : {}),
    ...(config.baseURL?.trim() ? { baseURL: config.baseURL.trim() } : {}),
    ...(config.cacheDir?.trim() ? { cacheDir: config.cacheDir.trim() } : {}),
    ...(config.modelsDevURL?.trim() ? { modelsDevURL: config.modelsDevURL.trim() } : {}),
    ...(config.modelsTtlMs && config.modelsTtlMs > 0 ? { modelsTtlMs: config.modelsTtlMs } : {}),
    ...(config.modelsDevTtlMs && config.modelsDevTtlMs > 0
      ? { modelsDevTtlMs: config.modelsDevTtlMs }
      : {}),
    ...(config.timeoutMs && config.timeoutMs > 0 ? { timeoutMs: config.timeoutMs } : {}),
    ...(config.offline !== undefined ? { offline: config.offline } : {}),
    ...(config.persist !== undefined ? { persist: config.persist } : {}),
    ...(config.costMultiplier && config.costMultiplier !== 1
      ? { costMultiplier: config.costMultiplier }
      : {}),
  }
}

interface RouteState {
  id: string
  displayName: string
  legacy: boolean
  live: LiveModels
  provider: Provider
}

/**
 * DSH/Cordis entrypoint.
 *
 * Two routes are registered:
 *   - `chadai`        -> active models (`is_old_model === false`)
 *   - `chadai-legacy` -> legacy models (`is_old_model === true`), optional
 *
 * The bundled catalog is mapped synchronously so the model picker is usable
 * immediately; a background load replaces it with live data.
 */
export function apply(ctx: Context | ChadAIDshContext, input: ChadAIDshConfig = {}): void {
  const config = input ?? {}
  const dsh = ctx as ChadAIDshContext
  const baseURL = effectiveBaseURL(toCoreConfig(config))
  const getKey = (): string | undefined => resolveApiKey(toCoreConfig(config))
  const includeNonChat = config.includeNonChat === true
  const showLegacy = config.showLegacy === true

  const activeID = config.activeProviderID?.trim() || "chadai"
  const activeName = config.activeProviderName?.trim() || "chad AI"
  const legacyID = config.legacyProviderID?.trim() || "chadai-legacy"
  const legacyName = config.legacyProviderName?.trim() || "chad AI (Legacy)"

  const fallback = createFallbackCatalog()
  const activeLive: LiveModels = {
    current: mapRouteModels(fallback, {
      legacy: false,
      includeNonChat,
      providerID: activeID,
      baseURL,
    }),
  }
  const legacyLive: LiveModels = {
    current: mapRouteModels(fallback, {
      legacy: true,
      includeNonChat,
      providerID: legacyID,
      baseURL,
    }),
  }

  const routes: RouteState[] = [
    {
      id: activeID,
      displayName: activeName,
      legacy: false,
      live: activeLive,
      provider: buildDynamicProvider(activeID, activeName, baseURL, activeLive, getKey),
    },
  ]

  if (showLegacy) {
    routes.push({
      id: legacyID,
      displayName: legacyName,
      legacy: true,
      live: legacyLive,
      provider: buildDynamicProvider(legacyID, legacyName, baseURL, legacyLive, getKey),
    })
  }

  const profiles = new Map<string, ResolvedPiAiProviderProfile>()
  for (const route of routes) {
    const profile: ResolvedPiAiProviderProfile = {
      provider: route.id,
      displayName: route.displayName,
      piProvider: route.provider,
      modelErrors: new Map<string, string>(),
      configuredMaxTokens: new Map<string, number>(),
      streamIdleTimeoutMs: 600_000,
      timeoutMs: 180_000,
      retryPolicy: resolveRetryPolicy(undefined, `${route.id} retryPolicy`),
      cacheRetention: "short",
      transport: "sse",
      maxRequestImageBytes: 20 * 1024 * 1024,
      maxRequestImages: 50,
      imageOffloadCountQuantum: 10,
      requestImagePixelBudget: 2048 * 2048,
      requestImageMaxBytes: 1024 * 1024,
    }
    profiles.set(route.id, profile)
  }

  const auth = {
    credentials: new EphemeralCredentialStore(),
    authContext: AUTH_CONTEXT,
  }
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    auth,
    resolveApiKey: async () => getKey(),
    resolveAttachments: () => dsh.get?.("attachments") as never,
  })

  dsh.llm.registerAdapter(routes.map((route) => route.id), adapter)

  // The catalog fetch is intentionally fire-and-forget: `apply` is synchronous
  // in Cordis, and the bundled models above keep the route usable meanwhile.
  const client = createChadAIClient(toCoreConfig(config))
  void client
    .load()
    .then((catalog: NormalizedCatalog) => {
      activeLive.current = mapRouteModels(catalog, {
        legacy: false,
        includeNonChat,
        providerID: activeID,
        baseURL,
      })
      legacyLive.current = mapRouteModels(catalog, {
        legacy: true,
        includeNonChat,
        providerID: legacyID,
        baseURL,
      })
      if (catalog.meta.warnings.length > 0) {
        console.warn(`[dsh-chadai] ${catalog.meta.warnings.join("; ")}`)
      }
    })
    .catch((error: unknown) => {
      console.warn(`[dsh-chadai] catalog refresh failed: ${errorMessage(error)}`)
    })
}