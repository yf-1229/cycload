/**
 * Coalesces rapid calls into one. Used for map movement, where a single
 * scroll-wheel zoom or a momentum drag emits a burst of end-of-move events and
 * each one would otherwise become its own network request and re-aggregation.
 */
export function createDebouncer(delayMs: number) {
  let timer: ReturnType<typeof setTimeout> | null = null
  return {
    schedule(callback: () => void) {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; callback() }, delayMs)
    },
    cancel() {
      if (timer !== null) { clearTimeout(timer); timer = null }
    },
  }
}
