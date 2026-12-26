import { distanceMeters, pathDistanceMeters } from './distance.ts'
import type { AnyPoint, LatLng, RouteMark } from './types.ts'

// Direction marks along a drawn route.
//
// Why this exists: the route line is ink (#0a0a0a) because a route has no
// severity, and the 通れない difficulty is #111111 — two near-black lines with a
// white casing, so a confirmed 通行止め report running down the same street was
// indistinguishable from the planned route. Arrows break that tie without
// stealing a report's data colour, and they say which end of the line the
// rider set out from, which the two endpoint discs alone never made obvious.
//
// Kept pure and dependency-free so the spacing and the bearings can be tested
// without a map: MapView only turns the result into divIcons.
export const ROUTE_ARROW_SPACING_METERS = 320
// A long tour would otherwise cover the map in chevrons; beyond this the marks
// stop being wayfinding and become texture.
export const MAX_ROUTE_ARROWS = 16

// The planner holds { lat, lng } waypoints, but MapView draws the sequence the
// router returned as [lat, lng] arrays, and that is what reaches this helper.
// Reading `a.lat` off an array gives undefined, i.e. NaN positions, and the map
// engine rejects a NaN position — so both shapes are accepted here rather than
// leaving the caller to guess which one this expects.
const asPoint = (point: AnyPoint): LatLng => Array.isArray(point)
  ? { lat: Number(point[0]), lng: Number(point[1]) }
  : { lat: Number(point?.lat), lng: Number(point?.lng ?? point?.lon) }

/** Compass bearing in degrees from north, 0-360, along the a→b segment. */
export function bearingDegrees(a: AnyPoint, b: AnyPoint): number {
  const start = asPoint(a), end = asPoint(b)
  const lat1 = (start.lat * Math.PI) / 180
  const lat2 = (end.lat * Math.PI) / 180
  const dLng = ((end.lng - start.lng) * Math.PI) / 180
  const y = Math.sin(dLng) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng)
  const degrees = (Math.atan2(y, x) * 180) / Math.PI
  return (degrees + 360) % 360
}

const pointAt = (a: AnyPoint, b: AnyPoint, t: number): LatLng => {
  const start = asPoint(a), end = asPoint(b)
  return {
    lat: start.lat + (end.lat - start.lat) * t,
    lng: start.lng + (end.lng - start.lng) * t,
  }
}

/**
 * Marks spaced evenly along the line, each pointing along the segment it sits on.
 *
 * `spacing` grows for long routes so the count stays under `max`: a 50km route
 * with 320m arrows would need 156 of them. The first and last arrows are inset
 * so they never sit under an endpoint disc, and a route shorter than one
 * spacing gets a single mark at its midpoint rather than none — a short line is
 * exactly where the direction is hardest to guess.
 */
export function routeDirectionMarks(points: AnyPoint[], { spacing = ROUTE_ARROW_SPACING_METERS, max = MAX_ROUTE_ARROWS }: { spacing?: number; max?: number } = {}): RouteMark[] {
  if (!Array.isArray(points) || points.length < 2) return []
  const total = pathDistanceMeters(points)
  if (!(total > 0)) return []
  const count = Math.max(1, Math.min(max, Math.floor(total / spacing)))
  const step = total / count
  const marks: RouteMark[] = []
  let travelled = 0
  let index = 1
  let segmentStart = 0
  let segmentLength = distanceMeters(points[0], points[1])
  for (let n = 0; n < count; n++) {
    // Half a step in, so the first mark clears the start disc and the last
    // clears the destination disc instead of hiding under them.
    const target = step * (n + 0.5)
    while (index < points.length - 1 && travelled + segmentLength < target) {
      travelled += segmentLength
      segmentStart += 1
      index += 1
      // Measured from segmentStart, not from the new index: on the final
      // advance index reaches points.length - 1, and points[index + 1] would
      // be undefined, giving NaN and pinning the last mark onto a vertex.
      segmentLength = distanceMeters(points[segmentStart], points[segmentStart + 1])
    }
    const within = segmentLength > 0 ? Math.min(1, Math.max(0, (target - travelled) / segmentLength)) : 0
    const from = points[segmentStart]
    const to = points[segmentStart + 1]
    marks.push({ ...pointAt(from, to, within), bearing: Math.round(bearingDegrees(from, to)) })
  }
  return marks
}
