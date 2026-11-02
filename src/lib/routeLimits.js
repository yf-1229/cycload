import {
  MAX_POINT_INTERVAL_METERS,
  MAX_ROAD_REPORT_METERS,
  distanceMeters,
  pathDistanceMeters,
} from './distance.js'

// Deciding whether a tapped point may be added is the only thing standing between
// a tap and a request to a shared public router, so the rules live here where they
// can be tested without a browser. `reason` maps to the hint shown to the user.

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
