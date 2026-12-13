import { DEFAULT_TIMEOUT_MS, KEY_PAGE_URL } from "./constants.js"
import { HttpError } from "./http.js"
import type { FetchLike } from "./types.js"

export interface VerifyTokenOptions {
  /** Bearer token to verify. */
  token: string
  /** Verification URL. Defaults to the public chad AI page. */
  verifyURL?: string
  /** Request timeout in milliseconds. */
  timeoutMs?: number
  /** Custom fetch implementation. */
  fetch?: FetchLike
  /** Caller cancellation. */
  signal?: AbortSignal
}

export interface TokenVerification {
  ok: boolean
  status: number
  url: string
}

/**
 * Verify a token with a lightweight authenticated GET.
 *
 * The chad AI setup flow uses the public site as a cheap credential gate:
 * 401/403 means the token is rejected. Other statuses are reported as-is so
 * the caller can decide whether to continue (for example, during an outage).
 */
export async function verifyChadAIToken(options: VerifyTokenOptions): Promise<TokenVerification> {
  const token = options.token.trim()
  if (!token) throw new HttpError("Token is empty", { url: options.verifyURL ?? KEY_PAGE_URL })

  const url = options.verifyURL?.trim() || KEY_PAGE_URL
  const fetchImpl = options.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== "function") {
    throw new HttpError("No fetch implementation is available", { url })
  }

  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(new Error("Request timed out")),
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  )
  const onAbort = (): void => controller.abort(options.signal?.reason)
  options.signal?.addEventListener("abort", onAbort, { once: true })

  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "text/html,application/json;q=0.9,*/*;q=0.8",
        authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    })
    await response.body?.cancel().catch(() => undefined)
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      url,
    }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(
      controller.signal.aborted
        ? controller.signal.reason instanceof Error
          ? controller.signal.reason.message
          : "Request aborted"
        : error instanceof Error
          ? error.message
          : String(error),
      { url, cause: error },
    )
  } finally {
    clearTimeout(timeout)
    options.signal?.removeEventListener("abort", onAbort)
  }
}