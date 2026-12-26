// Touch placement rule: outside a placement task a tap pans the map, so only a
// held press places a point there. Inside one (route drawing, road or place
// posting) the caller passes tapPlaces, and a tap places — the sheet says タップ,
// so the gesture has to be one. A press that travels past the slop is the map
// panning, not a placement, and the held press stays as the alternative.
// Fine pointers keep click-to-place, which is why desktop behavior is
// unchanged. Kept here (not in MapView) so the rule is unit-testable without
// a map engine.
export const LONG_PRESS_MS = 500
export const PRESS_SLOP_PX = 12
// A placement release also fires the map's click, so placements suppress the
// click that follows them for this long.
export const SUPPRESS_CLICK_MS = 800

// coarse: matchMedia('(pointer: coarse)'). downAt/upAt: Date.now() ms.
// movedPx: pointer travel between down and up. tapPlaces: the caller is in a
// placement task, where a tap is the instruction to place. Returns
// 'place' | 'ignore'. Non-coarse pointers always return 'tap': the caller
// uses its click path.
export function classifyPress({ coarse, downAt, upAt, movedPx, tapPlaces = false }: {
  coarse: boolean
  downAt: number
  upAt: number
  movedPx: number
  tapPlaces?: boolean
}): 'place' | 'tap' | 'ignore' {
  if (!coarse) return 'tap'
  if (!Number.isFinite(downAt) || !Number.isFinite(upAt) || !Number.isFinite(movedPx)) return 'ignore'
  if (movedPx > PRESS_SLOP_PX) return 'ignore'
  if (tapPlaces) return 'place'
  return upAt - downAt >= LONG_PRESS_MS ? 'place' : 'ignore'
}

export function clickSuppressed({ placedAt, now }: { placedAt: number; now: number }): boolean {
  if (!Number.isFinite(placedAt) || !Number.isFinite(now)) return false
  return now - placedAt < SUPPRESS_CLICK_MS
}
