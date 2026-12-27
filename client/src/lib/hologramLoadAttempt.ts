/** One terminal result per mounted load attempt; cancelled retries never report. */
export function createHologramLoadAttempt(callbacks: {
  onComplete?: () => void;
  onError?: (error: Error) => void;
}) {
  let active = true;
  let settled = false;
  return {
    isPending: () => active && !settled,
    complete() {
      if (!active || settled) return;
      settled = true;
      callbacks.onComplete?.();
    },
    fail(reason: unknown) {
      if (!active || settled) return;
      settled = true;
      const error = reason instanceof Error
        ? reason
        : new Error(typeof reason === 'string' ? reason : 'Professional reference motion could not be loaded.');
      callbacks.onError?.(error);
    },
    cancel() { active = false; },
  };
}
