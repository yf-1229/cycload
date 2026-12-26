import { distanceMeters, pathDistanceMeters } from './distance.ts'
import type { AnyPoint, LatLng } from './types.ts'

// Drag-the-line handles: the Komoot/Google-Maps interaction where the rider
// grabs the drawn line between two waypoints and pulls it onto a different
// street, instead of hunting for the nearest pin to drag.
//
// Kept pure next to routeDirection.js so the spacing and the invariant bounds
// are testable without a browser; MapView only turns the result into markers.
export const ROUTE_HANDLE_SPACING_METERS = 900
// Ten handles is a reshaping tool; more becomes texture that hides the line,
// and one handle per ~900m is what keeps the grab reachable mid-stretch.
export const MAX_ROUTE_HANDLES = 10

// The planner line reaches this helper as Leaflet [lat, lng] arrays; reading
// `.lat` off an array gives NaN and Leaflet throws on a NaN LatLng, so both
// shapes are accepted, exactly like routeDirection's asPoint.
const asPoint = (point: AnyPoint): LatLng => Array.isArray(point)
  ? { lat: Number(point[0]), lng: Number(point[1]) }
  : { lat: Number(point?.lat), lng: Number(point?.lng ?? point?.lon) }

const pointAt = (a: AnyPoint, b: AnyPoint, t: number): LatLng => {
  const start = asPoint(a), end = asPoint(b)
  return {
    lat: start.lat + (end.lat - start.lat) * t,
    lng: start.lng + (end.lng - start.lng) * t,
  }
}

/**
 * Handle positions spread along the drawn line, inset from both ends so a
 * handle never sits under a waypoint pin the user is meant to grab. A line
 * shorter than one spacing still gets a single grab point at its middle — a
 * straight line is exactly the case the rider most wants to bend.
 *
 * The positions never coincide with a route vertex on purpose: a handle is a
 * reshape affordance, and dropping it lands through insertTapIntoRoute(), which
 * is free to reorder it to any stretch of the line.
 */
export function routeHandlePositions(points: AnyPoint[], { spacing = ROUTE_HANDLE_SPACING_METERS, max = MAX_ROUTE_HANDLES }: { spacing?: number; max?: number } = {}): LatLng[] {
  if (!Array.isArray(points) || points.length < 2) return []
  const total = pathDistanceMeters(points)
  if (!(total > 0)) return []
  const count = Math.max(1, Math.min(max, Math.floor(total / spacing)))
  const step = total / count
  const handles: LatLng[] = []
  let travelled = 0
  let segmentStart = 0
  let segmentLength = distanceMeters(points[0], points[1])
  for (let n = 0; n < count; n++) {
    const target = step * (n + 0.5)
    while (segmentStart < points.length - 2 && travelled + segmentLength < target) {
      travelled += segmentLength
      segmentStart += 1
      // Measured from segmentStart: on the final advance, points[segmentStart + 1]
      // would be undefined and the mark would pin onto a NaN vertex.
      segmentLength = distanceMeters(points[segmentStart], points[segmentStart + 1])
    }
    const within = segmentLength > 0 ? Math.min(1, Math.max(0, (target - travelled) / segmentLength)) : 0
    handles.push(pointAt(points[segmentStart], points[segmentStart + 1], within))
  }
  return handles
}
