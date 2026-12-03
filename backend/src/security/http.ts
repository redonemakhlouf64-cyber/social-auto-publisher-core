/**
 * Shared helpers for outbound HTTP calls.
 *
 * Outbound platform and AI requests must never hang indefinitely. A bounded
 * timeout is especially important for publishing: if a platform accepted a
 * write but the response is lost, the scheduler marks the delivery uncertain
 * instead of retrying it blindly.
 */

export const EXTERNAL_REQUEST_TIMEOUT_MS = 30_000;

/** Use the caller's signal if present; otherwise apply a bounded timeout. */
export function externalRequestSignal(existing?: AbortSignal | null): AbortSignal {
  if (existing) return existing;
  return AbortSignal.timeout(EXTERNAL_REQUEST_TIMEOUT_MS);
}

/** True for fetch aborts caused by our timeout or an upstream abort. */
export function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'TimeoutError' || err.name === 'AbortError';
}
