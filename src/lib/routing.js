const ROUTER_REQUEST_INTERVAL_MS = 1000
let nextRouteRequestAt = 0

function abortError() {
  const error = new Error('ルート検索を中止しました')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError()
}

function wait(delay, signal) {
  if (!delay) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, delay)
    function done() { signal?.removeEventListener('abort', cancel); resolve() }
    function cancel() { clearTimeout(timer); reject(abortError()) }
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

export async function fetchRoutedBike(url, { signal } = {}) {
  throwIfAborted(signal)
  const requestAt = Math.max(Date.now(), nextRouteRequestAt)
  nextRouteRequestAt = requestAt + ROUTER_REQUEST_INTERVAL_MS
  // ponytail: per-tab throttle; move routing behind a service when public traffic needs cross-user limits.
  await wait(requestAt - Date.now(), signal)
  throwIfAborted(signal)
  return fetch(url, { signal })
}
