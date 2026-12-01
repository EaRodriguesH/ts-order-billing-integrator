import {
  UpstreamPermanentError,
  UpstreamTimeoutError,
  UpstreamTransientError,
} from "./errors.js";

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  timeoutMs: number;
}

export interface HttpJsonResult<T = unknown> {
  status: number;
  data: T;
  attempts: number;
}

const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 50,
  timeoutMs: 2000,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 5000);
  }
  return null;
}

export async function fetchJsonWithRetry(
  url: string,
  init: RequestInit,
  policy: Partial<RetryPolicy> = {},
): Promise<HttpJsonResult> {
  const cfg: RetryPolicy = { ...DEFAULT_RETRY_POLICY, ...policy };
  let lastError: Error | undefined;

  for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);

    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timer);

      if (response.ok) {
        const text = await response.text();
        try {
          const data = text.length > 0 ? JSON.parse(text) : null;
          return { status: response.status, data, attempts: attempt };
        } catch {
          throw new UpstreamPermanentError(
            response.status,
            `Malformed JSON returned by ${url}`,
          );
        }
      }

      const bodyPreview = (await response.text()).slice(0, 200);
      const isTransient = response.status === 429 || response.status >= 500;

      if (!isTransient) {
        throw new UpstreamPermanentError(
          response.status,
          `Upstream returned HTTP ${response.status}: ${bodyPreview}`,
        );
      }

      lastError = new UpstreamTransientError(
        `Upstream transient HTTP ${response.status}: ${bodyPreview}`,
        response.status,
      );

      if (attempt < cfg.maxAttempts) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        const delayMs = retryAfterMs ?? cfg.baseDelayMs * 2 ** (attempt - 1);
        await sleep(delayMs);
      }
    } catch (err) {
      clearTimeout(timer);

      if (err instanceof UpstreamPermanentError) {
        throw err;
      }

      if (err instanceof Error && err.name === "AbortError") {
        lastError = new UpstreamTimeoutError(cfg.timeoutMs);
      } else if (err instanceof UpstreamTransientError) {
        lastError = err;
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        lastError = new UpstreamTransientError(`Network error calling ${url}: ${msg}`);
      }

      if (attempt < cfg.maxAttempts) {
        await sleep(cfg.baseDelayMs * 2 ** (attempt - 1));
      }
    }
  }

  throw lastError ?? new UpstreamTransientError(`Failed calling ${url}`);
}
