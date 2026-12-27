// Pure geometry helpers for the 👍/✗ segment selection (long-press → drag).
// No I/O, no map engine: MapView feeds it road polylines read from the basemap
// tiles and this module snaps, measures and cuts. Everything here is unit
// tested in roadSegment.test.ts.

import { distanceMeters, pathDistanceMeters } from './distance.ts'
import { MAX_REACTION_METERS, MAX_REACTION_POINTS, MIN_REACTION_METERS, type ReactionGroup } from './reactions.ts'
import { COVERAGE_CELL_DEGREES } from './reportCoverage.ts'
import type { LatLngTuple } from './types.ts'

/** A long-press further than this from any road builds no segment (toast instead). Matches snapPointToRoad's 50m cap. */
export const ROAD_SNAP_MAX_METERS = 50
/** Long-press without a drag selects this much road, centred on the pressed point. */
export const DEFAULT_SEGMENT_METERS = 200
/** Below this drag length the drag counts as "no drag" and the default range applies. */
export const MIN_DRAG_METERS = MIN_REACTION_METERS

/** Basemap source-layers that carry road geometry (OpenFreeMap/OpenMapTiles: `transportation`; `road` kept for other styles). Our own GeoJSON sources are excluded by the caller. */
export const ROAD_SOURCE_LAYERS = new Set(['transportation', 'road'])

export interface RoadCandidate {
  /** [lat, lng] polyline of the road. */
  geometry: LatLngTuple[]
  properties?: Record<string, unknown>
}

export interface Projection {
  /** Closest point on the polyline, [lat, lng]. */
  point: LatLngTuple
  /** Distance from the query point to the polyline, in metres. */
  distanceMeters: number
  /** Distance along the polyline from its first vertex to the projection, in metres. */
  alongMeters: number
}

// Local equirectangular projection around a latitude: exact enough for the
// tens-of-metres thresholds used here (same approximation as reactions.ts).
function localScale(lat: number) {
  return { x: 111320 * Math.cos((lat * Math.PI) / 180), y: 110540 }
}

function toXY(point: LatLngTuple, scale: { x: number; y: number }): [number, number] {
  return [point[1] * scale.x, point[0] * scale.y]
}

/** Project a point onto one segment [a, b]; returns distance in metres, the ratio 0..1 along the segment, and the projected point. */
function projectOnSegment(p: LatLngTuple, a: LatLngTuple, b: LatLngTuple): { distanceMeters: number; ratio: number; point: LatLngTuple } {
  const scale = localScale(p[0])
  const [px, py] = toXY(p, scale)
  const [ax, ay] = toXY(a, scale)
  const [bx, by] = toXY(b, scale)
  const dx = bx - ax, dy = by - ay
  const lengthSq = dx * dx + dy * dy
  let ratio = lengthSq === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / lengthSq
  ratio = Math.max(0, Math.min(1, ratio))
  const point: LatLngTuple = [a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio]
  return { distanceMeters: Math.hypot(px - (ax + ratio * dx), py - (ay + ratio * dy)), ratio, point }
}

/** Project a point onto a polyline: nearest point, its distance, and its distance along the line. */
export function projectOnPolyline(point: LatLngTuple, line: LatLngTuple[]): Projection | null {
  if (line.length < 2) return null
  let best: Projection | null = null
  let along = 0
  for (let index = 1; index < line.length; index++) {
    const a = line[index - 1], b = line[index]
    const segmentLength = distanceMeters(a, b)
    const projected = projectOnSegment(point, a, b)
    if (!best || projected.distanceMeters < best.distanceMeters) {
      best = { point: projected.point, distanceMeters: projected.distanceMeters, alongMeters: along + segmentLength * projected.ratio }
    }
    along += segmentLength
  }
  return best
}

/** Distance from a point to the nearest point of a polyline, in metres. */
export function distanceToPolylineMeters(point: LatLngTuple, line: LatLngTuple[]): number {
  const projection = projectOnPolyline(point, line)
  return projection ? projection.distanceMeters : Infinity
}

/**
 * Pick the road candidate nearest to the pressed point. Candidates are the
 * basemap's road features (already filtered to road source-layers by the
 * caller); the winner is the one whose polyline passes closest, and it must be
 * within maxMeters or null is returned (the "press on a road" rule).
 */
export function nearestRoadCandidate(point: LatLngTuple, candidates: RoadCandidate[], maxMeters = ROAD_SNAP_MAX_METERS): { candidate: RoadCandidate; projection: Projection } | null {
  let best: { candidate: RoadCandidate; projection: Projection } | null = null
  for (const candidate of candidates) {
    const projection = projectOnPolyline(point, candidate.geometry)
    if (!projection) continue
    if (!best || projection.distanceMeters < best.projection.distanceMeters) best = { candidate, projection }
  }
  if (!best || best.projection.distanceMeters > maxMeters) return null
  return best
}

/** The point at `targetMeters` along the polyline (clamped to its extent). */
function pointAlongPolyline(line: LatLngTuple[], targetMeters: number): LatLngTuple {
  const total = pathDistanceMeters(line)
  const target = Math.max(0, Math.min(total, targetMeters))
  let along = 0
  for (let index = 1; index < line.length; index++) {
    const a = line[index - 1], b = line[index]
    const segmentLength = distanceMeters(a, b)
    if (along + segmentLength >= target && segmentLength > 0) {
      const ratio = (target - along) / segmentLength
      return [a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio]
    }
    along += segmentLength
  }
  return line[line.length - 1]
}

/**
 * 結果の点数を maxPoints 以下に間引く。両端は必ず保持し、ほぼ等間隔に頂点を選ぶ
 * 単純な間引き（曲線の形状を大きく崩さない）。密なタイル道路ジオメトリが
 * サーバー検証の点数上限 MAX_REACTION_POINTS を超えて400になるのを防ぐ。
 */
function thinToMaxPoints(points: LatLngTuple[], maxPoints: number): LatLngTuple[] {
  if (points.length <= maxPoints) return points
  const stride = (points.length - 1) / (maxPoints - 1)
  const thinned: LatLngTuple[] = []
  for (let index = 0; index < maxPoints; index++) thinned.push(points[Math.round(index * stride)])
  return thinned
}

/**
 * Cut the sub-polyline between two distances along the line (metres from the
 * first vertex). from/to are order-independent and clamped to the line's
 * extent. The result follows the exact road geometry — no straight segments
 * are invented between the ends. The result is thinned to at most
 * MAX_REACTION_POINTS points (both ends kept) so it always passes the server's
 * geometry validation.
 */
export function cutPolyline(line: LatLngTuple[], fromMeters: number, toMeters: number): LatLngTuple[] {
  if (line.length < 2) return []
  const total = pathDistanceMeters(line)
  const from = Math.max(0, Math.min(total, Math.min(fromMeters, toMeters)))
  const to = Math.max(0, Math.min(total, Math.max(fromMeters, toMeters)))
  const result: LatLngTuple[] = [pointAlongPolyline(line, from)]
  let along = 0
  for (let index = 1; index < line.length; index++) {
    const vertexAlong = along + distanceMeters(line[index - 1], line[index])
    // interior vertices strictly inside (from, to)
    if (vertexAlong > from && vertexAlong < to) result.push(line[index])
    along = vertexAlong
  }
  result.push(pointAlongPolyline(line, to))
  const deduped: LatLngTuple[] = []
  for (const point of result) {
    const last = deduped[deduped.length - 1]
    if (!last || last[0] !== point[0] || last[1] !== point[1]) deduped.push(point)
  }
  return thinToMaxPoints(deduped, MAX_REACTION_POINTS)
}

/**
 * The default segment when there was no (usable) drag: `totalMeters` of road
 * centred on the pressed projection, clamped to the line and to the allowed
 * 20m–2km range.
 */
export function defaultSegment(line: LatLngTuple[], projection: Projection, totalMeters = DEFAULT_SEGMENT_METERS): LatLngTuple[] {
  const total = pathDistanceMeters(line)
  // The window slides to stay on the road: near a line end it does not shrink
  // to half length, it shifts inward (still ~totalMeters unless the whole road
  // is shorter).
  const window = Math.max(MIN_REACTION_METERS, Math.min(totalMeters, MAX_REACTION_METERS, total))
  const from = Math.max(0, Math.min(total - window, projection.alongMeters - window / 2))
  return cutPolyline(line, from, from + window)
}

/**
 * Segment from a long-press + drag: both ends are projected onto the SAME road
 * polyline and the stretch between them is cut out. The drag never hops to a
 * different road — a drag across an intersection keeps extending along the
 * road that was pressed, which is the honest reading of the gesture and never
 * fabricates a straight line. Length is clamped to the allowed range; a drag
 * shorter than MIN_DRAG_METERS falls back to the default centred segment.
 */
export function segmentFromDrag(line: LatLngTuple[], start: Projection, end: Projection): LatLngTuple[] {
  const span = Math.abs(end.alongMeters - start.alongMeters)
  if (span < MIN_DRAG_METERS) return defaultSegment(line, start)
  let from = Math.min(start.alongMeters, end.alongMeters)
  let to = Math.max(start.alongMeters, end.alongMeters)
  if (to - from > MAX_REACTION_METERS) to = from + MAX_REACTION_METERS
  return cutPolyline(line, from, to)
}

/** Total length of a segment polyline in metres (display + clamp checks). */
export function segmentLengthMeters(segment: LatLngTuple[]): number {
  return pathDistanceMeters(segment)
}

export interface ReactionClusterCell {
  lat: number
  lng: number
  count: number
  radius: number
}

/**
 * Low-zoom (11–13) summary of 👍 groups: one circle per ~1.1km cell
 * (COVERAGE_CELL_DEGREES, the same cell the report-cluster summary uses),
 * sized like report clusters. Only 👍 counts toward "popular" — ✗ is safety
 * information, not popularity (same rule as popularReactions).
 */
export function reactionClusterCells(groups: ReactionGroup[]): ReactionClusterCell[] {
  interface Cell { latSum: number; lngSum: number; groups: number; count: number; latIndex: number; lngIndex: number }
  const cells = new Map<string, Cell>()
  for (const group of groups) {
    if (!group || group.emoji !== 'good') continue
    if (!Number.isFinite(group.center_lat) || !Number.isFinite(group.center_lng)) continue
    const latIndex = Math.floor(group.center_lat / COVERAGE_CELL_DEGREES)
    const lngIndex = Math.floor(group.center_lng / COVERAGE_CELL_DEGREES)
    const key = `${latIndex}:${lngIndex}`
    const cell = cells.get(key) || { latSum: 0, lngSum: 0, groups: 0, count: 0, latIndex, lngIndex }
    cell.latSum += group.center_lat
    cell.lngSum += group.center_lng
    cell.groups += 1
    cell.count += Math.max(1, Math.round(group.count))
    cells.set(key, cell)
  }
  return [...cells.values()].map((cell) => ({
    lat: cell.latSum / cell.groups,
    lng: cell.lngSum / cell.groups,
    count: cell.count,
    radius: Math.min(22, 7 + 3.2 * Math.log2(cell.count + 1)),
  }))
}
