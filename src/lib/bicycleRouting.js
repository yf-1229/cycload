import { MAX_ROAD_METERS, limitPathPoints, pathDistanceMeters } from './distance.js'
import { fetchRoutedBike } from './routing.js'

/**
 * Snaps all selected waypoints to an OpenStreetMap bicycle route. The public
 * service is intentionally isolated here so it can be replaced with a
 * self-hosted router without changing the UI.
 */
export async function fetchBicycleRoute(points, { signal } = {}) {
  if (!Array.isArray(points) || points.length < 2) return null
  if (pathDistanceMeters(points) > MAX_ROAD_METERS) throw new RangeError('route too long')
  const coordinates = points.map(({ lat, lng }) => `${lng},${lat}`).join(';')
  const url = `https://routing.openstreetmap.de/routed-bike/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`
  const res = await fetchRoutedBike(url, { signal })
  if (!res.ok) throw new Error(`Routing HTTP ${res.status}`)
  const data = await res.json()
  const route = data.routes?.[0]
  if (Number(route?.distance) > MAX_ROAD_METERS) throw new RangeError('route too long')
  const coordinatesOut = route?.geometry?.coordinates
  if (!Array.isArray(coordinatesOut) || coordinatesOut.length < 2) return null
  return limitPathPoints(coordinatesOut.map(([lng, lat]) => [lat, lng]))
}
