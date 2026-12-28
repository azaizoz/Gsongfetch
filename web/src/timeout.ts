/** Bounded requests: a home PC that accepts a connection but never
 * answers (e.g. Tailscale up, PC asleep) must not hang the app.
 * Every fetch in the app goes through one of these helpers. */

export class TimeoutError extends Error {
  constructor(message = "Request timed out") {
    super(message);
    this.name = "TimeoutError";
  }
}

export function isTimeoutError(err: unknown): boolean {
  return (
    err instanceof TimeoutError ||
    (typeof err === "object" &&
      err !== null &&
      "name" in err &&
      (err as { name?: unknown }).name === "TimeoutError")
  );
}

/** AbortController that fires after `ms`; `reset()` restarts the clock
 * (stall detection for streaming downloads), `clear()` disarms it. */
export function createTimeout(ms: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new TimeoutError()), ms);
  };
  arm();
  return {
    signal: controller.signal,
    reset: arm,
    clear: () => clearTimeout(timer),
    get timedOut() {
      return controller.signal.aborted && isTimeoutError(controller.signal.reason);
    },
  };
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** fetch() that always settles within `timeoutMs` (headers + body read
 * by the caller are the caller's concern; use createTimeout + reset()
 * for streaming bodies). Throws TimeoutError on timeout. */
export async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
  fetchFn: FetchFn = fetch,
): Promise<Response> {
  const timeout = createTimeout(timeoutMs);
  try {
    return await fetchFn(input, { ...init, signal: timeout.signal });
  } catch (err) {
    if (timeout.timedOut) throw new TimeoutError();
    throw err;
  } finally {
    timeout.clear();
  }
}
