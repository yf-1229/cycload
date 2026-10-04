import { MAX_ROUTE_PLANNER_POINTS } from './distance.js'

// Touch placement rule: a tap pans the map on coarse pointers, so only a
// held press places a point there. Fine pointers keep click-to-place, which
// is why desktop behavior is unchanged. Kept here (not in MapView) so the
// rule is unit-testable without Leaflet.
export const LONG_PRESS_MS = 500
export const PRESS_SLOP_PX = 12
// A long-press release still fires Leaflet's click, so placements suppress
// the click that follows them for this long.
export const SUPPRESS_CLICK_MS = 800

// coarse: matchMedia('(pointer: coarse)'). downAt/upAt: Date.now() ms.
// movedPx: pointer travel between down and up. Returns 'place' | 'ignore'.
// Non-coarse pointers always return 'tap': the caller uses its click path.
export function classifyPress({ coarse, downAt, upAt, movedPx }) {
  if (!coarse) return 'tap'
  if (!Number.isFinite(downAt) || !Number.isFinite(upAt)) return 'ignore'
  if (movedPx > PRESS_SLOP_PX) return 'ignore'
  return upAt - downAt >= LONG_PRESS_MS ? 'place' : 'ignore'
}

export function clickSuppressed({ placedAt, now }) {
  if (!Number.isFinite(placedAt) || !Number.isFinite(now)) return false
  return now - placedAt < SUPPRESS_CLICK_MS
}
