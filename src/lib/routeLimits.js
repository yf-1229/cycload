import {
  MAX_POINT_INTERVAL_METERS,
  MAX_ROAD_REPORT_METERS,
  MAX_ROUTE_PLANNER_POINTS,
  distanceMeters,
  pathDistanceMeters,
} from './distance.js'

// Deciding whether a tapped point may be added is the only thing standing between
// a tap and a request to a shared public router, so the rules live here where they
// can be tested without a browser. `reason` maps to the hint shown to the user.

/** Route planner: any two points may sit up to 1km apart, and 50 points is the cap. */
export function canAddRoutePoint(points, latlng) {
  if (points.length >= MAX_ROUTE_PLANNER_POINTS) return { ok: false, reason: 'too-many' }
  const last = points.at(-1)
  if (last && distanceMeters(last, latlng) > MAX_POINT_INTERVAL_METERS) return { ok: false, reason: 'too-long' }
  return { ok: true }
}

/**
 * Road report: same 1km spacing, but the whole snapped segment is also capped at
 * 10km, because a report is stored and drawn on the shared map.
 */
export function canAddRoadPoint(points, latlng) {
  if (points.length === 0) return { ok: true }
  const last = points.at(-1)
  if (distanceMeters(last, latlng) > MAX_POINT_INTERVAL_METERS) return { ok: false, reason: 'too-long' }
  if (pathDistanceMeters([...points, latlng]) > MAX_ROAD_REPORT_METERS) return { ok: false, reason: 'too-long' }
  return { ok: true }
}
