import type { ChadAIConfig } from "chadai-plugin-core"
import type { OpenCodeChadAIOptions } from "./config.js"

/** Build core client configuration from OpenCode plugin options. */
export function catalogConfig(options: OpenCodeChadAIOptions): ChadAIConfig {
  return {
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
    ...(options.modelsURL ? { modelsURL: options.modelsURL } : {}),
    ...(options.cacheDir ? { cacheDir: options.cacheDir } : {}),
    ...(options.headers ? { headers: options.headers } : {}),
    ...(options.modelsTtlMs !== undefined ? { modelsTtlMs: options.modelsTtlMs } : {}),
    ...(options.modelsDevTtlMs !== undefined ? { modelsDevTtlMs: options.modelsDevTtlMs } : {}),
    ...(options.modelsDevURL ? { modelsDevURL: options.modelsDevURL } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.offline !== undefined ? { offline: options.offline } : {}),
    ...(options.forceRefresh !== undefined ? { forceRefresh: options.forceRefresh } : {}),
    ...(options.persist !== undefined ? { persist: options.persist } : {}),
    ...(options.useModelsDevPackage !== undefined
      ? { useModelsDevPackage: options.useModelsDevPackage }
      : {}),
    ...(options.costMultiplier !== undefined ? { costMultiplier: options.costMultiplier } : {}),
  }
}