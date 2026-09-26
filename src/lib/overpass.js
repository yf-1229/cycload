import { MAX_POINT_INTERVAL_METERS, MAX_ROAD_POINTS, distanceMeters, limitPathPoints } from './distance.js'
import { fetchRoutedBike } from './routing.js'

const HIGHWAY_TYPES =
  'motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|living_street|cycleway|footway|path|track'

/**
 * Queries the Overpass API to find the road geometry closest to the given
 * lat/lng and returns it as an array of [lat, lng] pairs, or null on failure.
 */
export async function fetchNearbyRoad(lat, lng) {
  const query = `
[out:json][timeout:10];
way(around:80,${lat},${lng})[highway~"^(${HIGHWAY_TYPES})$"];
out geom 1;
`.trim()

  const res = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `data=${encodeURIComponent(query)}`,
  })

  if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`)

  const json = await res.json()
  const ways = (json.elements || []).filter(
    (e) => e.type === 'way' && Array.isArray(e.geometry) && e.geometry.length > 1,
  )

  if (ways.length === 0) return null

  // Pick the way whose closest node is nearest to the clicked point
  const target = { lat, lon: lng }
  const best = ways.reduce((prev, cur) => {
    const d = (w) => Math.min(...w.geometry.map((n) => dist(n, target)))
    return d(cur) < d(prev) ? cur : prev
  })

  return limitPathPoints(best.geometry.map((n) => [n.lat, n.lon]))
}

function dist(a, b) {
  const dlat = a.lat - b.lat
  const dlon = a.lon - b.lon
  return dlat * dlat + dlon * dlon
}

/**
 * Snaps all selected waypoints to an OpenStreetMap bicycle route. The public
 * service is intentionally isolated here so it can be replaced with a
 * self-hosted router without changing the UI.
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
  if (points.slice(1).some((point, index) => distanceMeters(points[index], point) > MAX_POINT_INTERVAL_METERS)) {
    throw new RangeError('point interval too long')
  }
  if (points.length <= MAX_ROAD_POINTS) return points
  const reduced = [points[0]]
  let lastIndex = 0
  for (let index = 1; index < points.length; index++) {
    if (distanceMeters(points[lastIndex], points[index]) <= MAX_POINT_INTERVAL_METERS) continue
    if (index - 1 === lastIndex) throw new RangeError('point interval too long')
    reduced.push(points[index - 1])
    lastIndex = index - 1
  }
  if (lastIndex !== points.length - 1) reduced.push(points.at(-1))
  if (reduced.length > MAX_ROAD_POINTS) throw new RangeError('point interval too long')
  return limitPathPoints(reduced, MAX_ROAD_POINTS)
}
