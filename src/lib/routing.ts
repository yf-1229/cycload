const ROUTER_REQUEST_INTERVAL_MS = 1000
const ROUTER_TIMEOUT_MS = 15000
let nextRouteRequestAt = 0

/**
 * Releases the pending pacing slot. The 1s pacing itself is a production
 * requirement — it is what keeps the tab inside the public router's published
 * usage policy — and is unchanged; this exists because the slot lives in
 * module state, so without it every test in a file inherits the previous
 * test's remaining second and spends it waiting.
 */
export function resetRouteThrottle() {
  nextRouteRequestAt = 0
}

function abortError() {
  const error = new Error('ルート検索を中止しました')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal?: AbortSignal | null) {
  if (signal?.aborted) throw abortError()
}

function wait(delay: number, signal?: AbortSignal | null): Promise<void> {
  if (!delay) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, delay)
    function done() { signal?.removeEventListener('abort', cancel); resolve() }
    function cancel() { clearTimeout(timer); reject(abortError()) }
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

export async function fetchRoutedBike(url: string, { signal }: { signal?: AbortSignal } = {}): Promise<Response> {
  throwIfAborted(signal)
  const requestAt = Math.max(Date.now(), nextRouteRequestAt)
  nextRouteRequestAt = requestAt + ROUTER_REQUEST_INTERVAL_MS
  // ponytail: per-tab throttle; move routing behind a service when public traffic needs cross-user limits.
  await wait(requestAt - Date.now(), signal)
  throwIfAborted(signal)
  // The public router has no deadline of its own. Without one the caller can sit
  // in its loading state forever and leave every route action disabled.
  const timeout = AbortSignal.timeout(ROUTER_TIMEOUT_MS)
  return fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
}
