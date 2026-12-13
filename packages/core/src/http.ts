import { DEFAULT_TIMEOUT_MS } from "./constants.js"
import type { FetchLike } from "./types.js"

/** Error thrown for non-2xx responses and transport failures. */
export class HttpError extends Error {
  readonly status?: number
  readonly url: string
  readonly bodyPreview?: string

  constructor(
    message: string,
    options: { url: string; status?: number; bodyPreview?: string; cause?: unknown },
  ) {
    super(message, { cause: options.cause })
    this.name = "HttpError"
    this.url = options.url
    if (options.status !== undefined) this.status = options.status
    if (options.bodyPreview !== undefined) this.bodyPreview = options.bodyPreview
  }
}

export interface FetchJsonOptions {
  url: string
  headers?: Record<string, string>
  timeoutMs?: number
  signal?: AbortSignal
  fetch?: FetchLike
}

/** Read a response body into a short, non-secret diagnostic preview. */
async function preview(response: Response): Promise<string | undefined> {
  try {
    const text = await response.text()
    return text.slice(0, 500)
  } catch {
    return undefined
  }
}

/**
 * Fetch JSON with a timeout, redirect following and readable errors.
 *
 * The caller decides whether a failure is fatal: catalog loading deliberately
 * turns this error into a stale-cache or built-in fallback.
 */
export async function fetchJson<T>(options: FetchJsonOptions): Promise<T> {
  const fetchImpl = options.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== "function") {
    throw new HttpError("No fetch implementation is available", { url: options.url })
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new Error("Request timed out")), timeoutMs)
  const onAbort = (): void => controller.abort(options.signal?.reason)
  options.signal?.addEventListener("abort", onAbort, { once: true })

  try {
    const response = await fetchImpl(options.url, {
      method: "GET",
      headers: {
        accept: "application/json",
        ...options.headers,
      },
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new HttpError(`Request failed with HTTP ${response.status}`, {
        url: options.url,
        status: response.status,
        bodyPreview: await preview(response),
      })
    }

    const text = await response.text()
    if (!text.trim()) {
      throw new HttpError("Response body is empty", { url: options.url })
    }

    try {
      return JSON.parse(text) as T
    } catch (error) {
      throw new HttpError("Response body is not valid JSON", {
        url: options.url,
        bodyPreview: text.slice(0, 500),
        cause: error,
      })
    }
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (controller.signal.aborted) {
      const reason = controller.signal.reason
      throw new HttpError(reason instanceof Error ? reason.message : "Request aborted", {
        url: options.url,
        cause: error,
      })
    }
    throw new HttpError(error instanceof Error ? error.message : String(error), {
      url: options.url,
      cause: error,
    })
  } finally {
    clearTimeout(timeout)
    options.signal?.removeEventListener("abort", onAbort)
  }
}