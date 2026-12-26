export const MAX_POINT_INTERVAL_METERS = 1000
export const MAX_ROAD_POINTS = 500
// Per-point spacing alone bounds nothing in aggregate: 500 points 1km apart is
// 499km of "road", which the shared map would happily render. This caps what a
// single road report may claim. The route planner is deliberately not subject to
// it — drawing a long route is legitimate, storing one is not.
export const MAX_ROAD_REPORT_METERS = 10000
// Every waypoint costs one request to the shared public router, and that router
// starts refusing around 500 coordinates. Without a cap a user can queue
// hundreds of requests and spend the rest of the session waiting on timeouts.
// 50 points already allows a ~50km route, since points may sit 1km apart.
export const MAX_ROUTE_PLANNER_POINTS = 50

import type { AnyPoint, LatLng, LatLngTuple } from './types.ts'

const coordinates = (point: AnyPoint): LatLng => Array.isArray(point)
  ? { lat: Number(point[0]), lng: Number(point[1]) }
  : { lat: Number(point?.lat), lng: Number(point?.lng ?? point?.lon) }

export function distanceMeters(a: AnyPoint, b: AnyPoint): number {
  const start = coordinates(a), end = coordinates(b), radians = Math.PI / 180
  const x = (end.lng - start.lng) * radians * Math.cos((start.lat + end.lat) * radians / 2)
  const y = (end.lat - start.lat) * radians
  return Math.sqrt(x * x + y * y) * 6371000
}

export function pathDistanceMeters(points: AnyPoint[]): number {
  return points.slice(1).reduce((total, point, index) => total + distanceMeters(points[index], point), 0)
}

export function limitPathPoints<T extends AnyPoint>(points: T[], limit = MAX_ROAD_POINTS): T[] {
  if (points.length <= limit) return points
  return Array.from({ length: limit }, (_, index) => points[Math.round(index * (points.length - 1) / (limit - 1))])
}
