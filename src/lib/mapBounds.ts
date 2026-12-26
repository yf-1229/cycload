// Widening the first viewport is the only place the app fetches outside what
// the map shows: a fresh visit that lands on empty ground should still show
// that the pilot has reports somewhere near, instead of a bare basemap.
// Web Mercator cannot render past ±85°, so the growth is clamped there rather
// than asking the API for a box that does not exist.
const MAX_LAT = 85
const MAX_LNG = 180

import type { AnyPoint, Bounds } from './types.ts'

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/**
 * Grow a box by a fraction of its own span on every side. The map fetches with
 * a small pad so a report just outside the viewport is already loaded when the
 * user pans to it, without asking for a second, much larger area.
 */
export function padBounds(bounds: Bounds, fraction: number = 0.1): Bounds {
  const latPad = (bounds.north - bounds.south) * fraction
  const lngPad = (bounds.east - bounds.west) * fraction
  return {
    south: clamp(bounds.south - latPad, -MAX_LAT, MAX_LAT),
    west: clamp(bounds.west - lngPad, -MAX_LNG, MAX_LNG),
    north: clamp(bounds.north + latPad, -MAX_LAT, MAX_LAT),
    east: clamp(bounds.east + lngPad, -MAX_LNG, MAX_LNG),
  }
}

export function expandBounds(bounds: Bounds, factor: number = 2): Bounds {
  const latPad = ((bounds.north - bounds.south) * (factor - 1)) / 2
  const lngPad = ((bounds.east - bounds.west) * (factor - 1)) / 2
  return {
    south: clamp(bounds.south - latPad, -MAX_LAT, MAX_LAT),
    west: clamp(bounds.west - lngPad, -MAX_LNG, MAX_LNG),
    north: clamp(bounds.north + latPad, -MAX_LAT, MAX_LAT),
    east: clamp(bounds.east + lngPad, -MAX_LNG, MAX_LNG),
  }
}

/**
 * Whether any of these points (either `{ lat, lng }` or `[lat, lng]`) falls
 * outside a box. Reports are fetched for the visible bounds only, so a route
 * that leaves them was judged where it was visible and nowhere else — the
 * finished panel has to say so instead of claiming 「経路上の報告 なし」 for a
 * stretch nobody looked at.
 */
export function pointsOutsideBounds(points: AnyPoint[] | null | undefined, bounds: Bounds | null | undefined): boolean {
  if (!bounds || !Array.isArray(points)) return false
  return points.some((point) => {
    const lat = Number(Array.isArray(point) ? point[0] : point?.lat)
    const lng = Number(Array.isArray(point) ? point[1] : point?.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false
    return lat < bounds.south || lat > bounds.north || lng < bounds.west || lng > bounds.east
  })
}
