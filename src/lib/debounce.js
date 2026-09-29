/**
 * Coalesces rapid calls into one. Used for map movement, where a single
 * scroll-wheel zoom or a momentum drag emits a burst of end-of-move events and
 * each one would otherwise become its own network request and re-aggregation.
 */
export function createDebouncer(delayMs) {
  let timer = null
  return {
    schedule(callback) {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; callback() }, delayMs)
    },
    cancel() {
      if (timer !== null) { clearTimeout(timer); timer = null }
    },
  }
}
