import { MAX_ROAD_METERS, limitPathPoints, pathDistanceMeters } from './distance.js'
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
