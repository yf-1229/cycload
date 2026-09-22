import { distanceMeters } from './distance.js'
import { fetchRoutedBike } from './routing.js'

const ROUTER_ENDPOINT = 'https://routing.openstreetmap.de/routed-bike/route/v1/driving'
export const MAX_ROUTE_DISTANCE_METERS = 200000

function pointFrom(value) {
  const lat = Number(Array.isArray(value) ? value[0] : value?.lat)
  const lng = Number(Array.isArray(value) ? value[1] : value?.lng)
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new TypeError('出発地点または目的地が正しくありません')
  }
  return { lat, lng }
}

function routePoints(route) {
  const coordinates = route?.geometry?.coordinates
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null
  const points = coordinates.map(([lng, lat]) => [Number(lat), Number(lng)])
  return points.every(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180)
    ? points
    : null
}

export async function fetchRouteCandidates(start, end, { signal } = {}) {
  const origin = pointFrom(start)
  const destination = pointFrom(end)
  if (distanceMeters(origin, destination) > MAX_ROUTE_DISTANCE_METERS) throw new RangeError('ルートは200km以内で選んでください')
  const coordinates = `${origin.lng},${origin.lat};${destination.lng},${destination.lat}`
  const url = new URL(`${ROUTER_ENDPOINT}/${coordinates}`)
  url.search = new URLSearchParams({ alternatives: '3', overview: 'full', geometries: 'geojson', steps: 'false' })

  const response = await fetchRoutedBike(url, { signal })
  const data = await response.json().catch(() => null)
  if (!response.ok || data?.code !== 'Ok') throw new Error('自転車ルートを取得できませんでした')

  const candidates = (data.routes || []).map((route) => {
    const points = routePoints(route)
    if (!points) return null
    const distance = Number(route.distance)
    const duration = Number(route.duration)
    if (!Number.isFinite(distance) || distance < 0 || distance > MAX_ROUTE_DISTANCE_METERS || !Number.isFinite(duration) || duration < 0) return null
    return { distance, duration, points }
  }).filter(Boolean)

  if (!candidates.length) throw new Error('自転車ルート候補を取得できませんでした')
  return candidates
}
