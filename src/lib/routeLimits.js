import {
  MAX_POINT_INTERVAL_METERS,
  MAX_ROAD_REPORT_METERS,
  MAX_ROUTE_PLANNER_POINTS,
  distanceMeters,
  pathDistanceMeters,
} from './distance.js'
import { formatNumber } from './i18n.js'

// Deciding whether a tapped point may be added is the only thing standing between
// a tap and a request to a shared public router, so the rules live here where they
// can be tested without a browser. `reason` maps to the hint shown to the user.

/** "820 m" / "1.2 km" — the wording the planner already uses for route lengths. */
export function distanceLabel(meters, language = 'ja') {
  if (meters >= 1000) {
    return `${formatNumber(meters / 1000, { minimumFractionDigits: meters >= 10000 ? 0 : 1, maximumFractionDigits: meters >= 10000 ? 0 : 1 }, language)} km`
  }
  return `${formatNumber(Math.round(meters), {}, language)} m`
}

/** The first pair of consecutive points more than 1km apart, or null. */
function spacingIssue(points) {
  for (let index = 1; index < points.length; index += 1) {
    const meters = distanceMeters(points[index - 1], points[index])
    if (meters > MAX_POINT_INTERVAL_METERS) return { index: index - 1, meters }
  }
  return null
}

/** Route planner: any two points may sit up to 1km apart, and 50 points is the cap. */
export function canAddRoutePoint(points, latlng) {
  if (points.length >= MAX_ROUTE_PLANNER_POINTS) return { ok: false, reason: 'too-many' }
  const last = points.at(-1)
  if (last && distanceMeters(last, latlng) > MAX_POINT_INTERVAL_METERS) return { ok: false, reason: 'too-long' }
  // A list that already carries a gap cannot be repaired by appending, because a
  // new point always lands at the end. Refusing here keeps the planner from
  // accepting taps into a state it could neither finish nor fix.
  if (spacingIssue(points)) return { ok: false, reason: 'too-long' }
  return { ok: true }
}

/**
 * Route planner: removing a point joins its two neighbours, which is the only way
 * a legal list can become illegal. Refusing that removal keeps every list the user
 * can reach within 1km, so the 1km rule can only ever refuse a single action the
 * user can redo differently — never strand a drawn route. `index` and `meters`
 * let the message name the pair that would be left too far apart.
 */
export function canRemoveRoutePoint(points, index) {
  const before = points[index - 1]
  const after = points[index + 1]
  if (!before || !after) return { ok: true }
  const meters = distanceMeters(before, after)
  if (meters <= MAX_POINT_INTERVAL_METERS) return { ok: true }
  return { ok: false, reason: 'too-long', index, meters }
}

/**
 * The 10km cap applies to what is stored, which is the snapped geometry rather
 * than the waypoints the user placed: a road that bends can be longer than the
 * taps that asked for it. The Worker enforces the same thing on the same array,
 * so checking it here is what stops a section being refused after the user has
 * already confirmed it.
 */
export function isRoadReportTooLong(points) {
  return pathDistanceMeters(points) > MAX_ROAD_REPORT_METERS
}

/**
 * Road report: same 1km spacing, but the whole snapped segment is also capped at
 * 10km, because a report is stored and drawn on the shared map.
 */
export function canAddRoadPoint(points, latlng) {
  if (points.length === 0) return { ok: true }
  const last = points.at(-1)
  if (distanceMeters(last, latlng) > MAX_POINT_INTERVAL_METERS) return { ok: false, reason: 'too-long' }
  if (isRoadReportTooLong([...points, latlng])) return { ok: false, reason: 'too-long' }
  return { ok: true }
}
