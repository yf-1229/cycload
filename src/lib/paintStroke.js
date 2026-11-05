import { MAX_POINT_INTERVAL_METERS, distanceMeters, limitPathPoints } from './distance.js'

function validPoint(point) {
  return Number.isFinite(point?.lat) && Number.isFinite(point?.lng)
    && Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180
}

/** true if the movement from prev to next is at least minMeters (null prev = always true). */
export function collectStrokePoint(prev, next, minMeters = 5) {
  if (!prev) return true
  return distanceMeters(prev, next) >= minMeters
}

/**
 * Convert a raw paint stroke into road report waypoints: at most 500 points,
 * with adjacent spacing validated against the 1km rule.
 */
export function strokeToWaypoints(raw) {
  if (!Array.isArray(raw)) return { ok: false, reason: 'too-few' }

  // Remove invalid points and consecutive duplicates.
  const cleaned = []
  for (const point of raw) {
    if (!validPoint(point)) continue
    const last = cleaned.at(-1)
    if (last && distanceMeters(last, point) === 0) continue
    cleaned.push(point)
  }
  if (cleaned.length < 2) return { ok: false, reason: 'too-few' }

  const waypoints = limitPathPoints(cleaned, 500)

  // Validate adjacent spacing.
  for (let i = 1; i < waypoints.length; i += 1) {
    if (distanceMeters(waypoints[i - 1], waypoints[i]) > MAX_POINT_INTERVAL_METERS) {
      return { ok: false, reason: 'too-long' }
    }
  }
  return { ok: true, waypoints }
}

/**
 * Remove points within radiusMeters of any trail point, then return the longest
 * consecutive run of remaining points (ties: first wins). Empty trail or
 * non-positive radius returns a copy of the input unchanged.
 */
export function applyEraser(points, trail, radiusMeters) {
  if (!Array.isArray(points)) return []
  if (!Array.isArray(trail) || trail.length === 0 || !(radiusMeters > 0)) return [...points]

  const removed = points.map((point) =>
    trail.some((t) => distanceMeters(point, t) <= radiusMeters))

  let bestStart = -1
  let bestLength = 0
  let runStart = -1
  let runLength = 0
  for (let i = 0; i < points.length; i += 1) {
    if (removed[i]) {
      runStart = -1
      runLength = 0
    } else {
      if (runStart === -1) runStart = i
      runLength += 1
      if (runLength > bestLength) {
        bestStart = runStart
        bestLength = runLength
      }
    }
  }
  if (bestLength === 0) return []
  return points.slice(bestStart, bestStart + bestLength)
}
