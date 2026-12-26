import {
  MAX_POINT_INTERVAL_METERS,
  MAX_ROAD_REPORT_METERS,
  MAX_ROUTE_PLANNER_POINTS,
  distanceMeters,
  pathDistanceMeters,
} from './distance.ts'
import { formatNumber } from './i18n.ts'
import type { AnyPoint } from './types.ts'

/** Result of the planner's add-point gate. */
export interface AddPointResult {
  ok: boolean
  reason?: 'too-many' | 'too-long'
}

// Removal no longer has a gate here: deleting a waypoint is repaired by the same
// expansion that fills a far tap (routeFill.js `deleteRoutePoint`), so the 1km
// rule never refuses the edit the user is midway through — the 50-point budget
// is the only refusal left, and a refused delete leaves the list untouched.

/** "820 m" / "1.2 km" — the wording the planner already uses for route lengths. */
export function distanceLabel(meters: number, language: string = 'ja'): string {
  if (meters >= 1000) {
    return `${formatNumber(meters / 1000, { minimumFractionDigits: meters >= 10000 ? 0 : 1, maximumFractionDigits: meters >= 10000 ? 0 : 1 }, language)} km`
  }
  return `${formatNumber(Math.round(meters), {}, language)} m`
}

/** The first pair of consecutive points more than 1km apart, or null. */
function spacingIssue(points: AnyPoint[]): { index: number; meters: number } | null {
  for (let index = 1; index < points.length; index += 1) {
    const meters = distanceMeters(points[index - 1], points[index])
    if (meters > MAX_POINT_INTERVAL_METERS) return { index: index - 1, meters }
  }
  return null
}

/** Route planner: any two points may sit up to 1km apart, and 50 points is the cap. */
export function canAddRoutePoint(points: AnyPoint[], latlng: AnyPoint): AddPointResult {
  if (points.length >= MAX_ROUTE_PLANNER_POINTS) return { ok: false, reason: 'too-many' }
  const last = points.at(-1)
  if (last && distanceMeters(last, latlng) > MAX_POINT_INTERVAL_METERS) return { ok: false, reason: 'too-long' }
  // A list that already carries a gap cannot be repaired by appending, because a
  // new point always lands at the end. Refusing here keeps the planner from
  // accepting taps into a state it could neither finish nor fix.
  if (spacingIssue(points)) return { ok: false, reason: 'too-long' }
  return { ok: true }
}

// Deciding whether a tapped point may be added is the only thing standing between
// a tap and a request to a shared public router, so the rules live here where they
// can be tested without a browser. `reason` maps to the hint shown to the user.
// Removal no longer has a gate here: deleting a waypoint is repaired by the same
// expansion that fills a far tap (routeFill.js `deleteRoutePoint`), so the 1km
// rule never refuses the edit the user is midway through — the 50-point budget
// is the only refusal left, and a refused delete leaves the list untouched.

/**
 * The 10km cap applies to what is stored, which is the snapped geometry rather
 * than the waypoints the user placed: a road that bends can be longer than the
 * taps that asked for it. The Worker enforces the same thing on the same array,
 * so checking it here is what stops a section being refused after the user has
 * already confirmed it.
 */
export function isRoadReportTooLong(points: AnyPoint[]): boolean {
  return pathDistanceMeters(points) > MAX_ROAD_REPORT_METERS
}

/**
 * Road report: same 1km spacing, but the whole snapped segment is also capped at
 * 10km, because a report is stored and drawn on the shared map.
 */
export function canAddRoadPoint(points: AnyPoint[], latlng: AnyPoint): AddPointResult {
  if (points.length === 0) return { ok: true }
  const last = points.at(-1)
  if (distanceMeters(last, latlng) > MAX_POINT_INTERVAL_METERS) return { ok: false, reason: 'too-long' }
  if (isRoadReportTooLong([...points, latlng])) return { ok: false, reason: 'too-long' }
  return { ok: true }
}
