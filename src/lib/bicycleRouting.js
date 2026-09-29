import { MAX_POINT_INTERVAL_METERS, MAX_ROAD_POINTS, distanceMeters, limitPathPoints } from './distance.js'
import { fetchRoutedBike } from './routing.js'

/**
 * Snaps all selected waypoints to an OpenStreetMap bicycle route. The public
 * service is intentionally isolated here so it can be replaced with a
 * self-hosted router without changing the UI.
 *
 * Both the requested waypoints and the router's own geometry are rejected when
 * any two consecutive points are more than MAX_POINT_INTERVAL_METERS apart, so
 * neither a sparse user selection nor a sparse reply can inflate the stored road
 * into something far longer than the user drew.
 */
export async function fetchBicycleRoute(points, { signal } = {}) {
  if (!Array.isArray(points) || points.length < 2) return null
  if (points.slice(1).some((point, index) => distanceMeters(points[index], point) > MAX_POINT_INTERVAL_METERS)) {
    throw new RangeError('point interval too long')
  }
  const coordinates = points.map(({ lat, lng }) => `${lng},${lat}`).join(';')
  const url = `https://routing.openstreetmap.de/routed-bike/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`
  const res = await fetchRoutedBike(url, { signal })
  if (!res.ok) throw new Error(`Routing HTTP ${res.status}`)
  const data = await res.json()
  const route = data.routes?.[0]
  const coordinatesOut = route?.geometry?.coordinates
  if (!Array.isArray(coordinatesOut) || coordinatesOut.length < 2) return null
  return reduceRoutePoints(coordinatesOut.map(([lng, lat]) => [lat, lng]))
}

function reduceRoutePoints(points) {
  // A gap here comes from the router, not from the user, so blaming the drawn
  // points with "point interval too long" would be wrong. Returning null sends the
  // caller down the straight-line fallback, which at least tells the truth.
  if (points.slice(1).some((point, index) => distanceMeters(points[index], point) > MAX_POINT_INTERVAL_METERS)) {
    return null
  }
  if (points.length <= MAX_ROAD_POINTS) return points
  const reduced = [points[0]]
  let lastIndex = 0
  for (let index = 1; index < points.length; index++) {
    if (distanceMeters(points[lastIndex], points[index]) <= MAX_POINT_INTERVAL_METERS) continue
    // Unreachable while the gap check above holds, but never blame the user for it.
    if (index - 1 === lastIndex) return null
    reduced.push(points[index - 1])
    lastIndex = index - 1
  }
  if (lastIndex !== points.length - 1) reduced.push(points.at(-1))
  // A very long route can still reduce to more points than a road report may
  // carry. Sampling down keeps a usable, if coarser, line instead of failing.
  return limitPathPoints(reduced, MAX_ROAD_POINTS)
}
