import { getRoadPoints } from './roadGeometry.ts'
import { DIFFICULTY_LEVELS, difficultyInfo } from './difficulty.ts'
import { distanceMeters } from './distance.ts'
import type { AnyPoint, Bounds, DetourSuggestion, DifficultyLevelInfo, LatLng, Report, RouteReportHit } from './types.ts'

// Reading the reports the map already loaded is what turns a drawn line into an
// informed one: the app can say "this line crosses three reports" and offer a
// way around the ones that matter. Everything here is pure and works on the
// viewport's reports, so no extra request is made for a suggestion — the only
// request a suggestion costs is the re-route the user explicitly asks for.

// 押し歩き(3) and 通れない(4) are the levels a rider should be routed around;
// 注意(1) is a note, not an obstacle.
export const BLOCKING_DIFFICULTY = 3

// How close a report has to be to the drawn line to count as on it. 30m is a
// road's width plus the error of a tap-drawn report: the same street drawn by
// two people lands inside it, while the parallel street a block away does not.
export const ROUTE_CORRIDOR_METERS = 30

const METERS_PER_DEGREE_LAT = 111_320

function asPoint(point: AnyPoint): LatLng {
  if (Array.isArray(point)) return { lat: Number(point[0]), lng: Number(point[1]) }
  return { lat: Number(point?.lat), lng: Number(point?.lng ?? point?.lon) }
}

function isFinitePoint(point: LatLng): boolean {
  return !!point && Number.isFinite(point.lat) && Number.isFinite(point.lng) && Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180
}

function normalizeLine(points: unknown): LatLng[] {
  if (!Array.isArray(points)) return []
  return points.map(asPoint).filter(isFinitePoint)
}

/** Difficulty of an aggregated or single report, clamped to the known levels. */
function reportDifficulty(report: Report | null | undefined): number {
  return Math.max(0, Math.min(4, Math.round(Number(report?.average_difficulty ?? report?.difficulty) || 0)))
}

// Local flat projection around one latitude, in metres. Good to a few
// centimetres over the few hundred metres a suggestion moves, which is all this
// needs; a full geodesic library would buy accuracy nobody can tap.
function localMeters(point: LatLng, originLat: number): { x: number; y: number } {
  return {
    x: point.lng * METERS_PER_DEGREE_LAT * Math.cos((originLat * Math.PI) / 180),
    y: point.lat * METERS_PER_DEGREE_LAT,
  }
}

function fromLocalMeters(x: number, y: number, originLat: number): LatLng {
  return {
    lat: y / METERS_PER_DEGREE_LAT,
    lng: x / (METERS_PER_DEGREE_LAT * Math.cos((originLat * Math.PI) / 180)),
  }
}

function boundsOf(points: LatLng[]): Bounds {
  const bounds: Bounds = { south: Infinity, west: Infinity, north: -Infinity, east: -Infinity }
  for (const point of points) {
    if (point.lat < bounds.south) bounds.south = point.lat
    if (point.lat > bounds.north) bounds.north = point.lat
    if (point.lng < bounds.west) bounds.west = point.lng
    if (point.lng > bounds.east) bounds.east = point.lng
  }
  return bounds
}

function growBounds(bounds: Bounds, meters: number): Bounds {
  const lat = Math.max(Math.abs(bounds.north), Math.abs(bounds.south))
  const dLat = meters / METERS_PER_DEGREE_LAT
  const metersPerDegreeLng = Math.max(1, METERS_PER_DEGREE_LAT * Math.cos((Math.min(lat, 89) * Math.PI) / 180))
  const dLng = meters / metersPerDegreeLng
  return { south: bounds.south - dLat, north: bounds.north + dLat, west: bounds.west - dLng, east: bounds.east + dLng }
}

function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return !(a.north < b.south || b.north < a.south || a.east < b.west || b.east < a.west)
}

interface NearestOnLine {
  distance: number
  point: LatLng
  direction: { x: number; y: number }
  originLat: number
  index: number
}

/** Nearest point of a polyline to a target: distance, position and direction. */
function nearestOnLine(line: LatLng[], target: LatLng): NearestOnLine {
  let best: NearestOnLine | null = null
  for (let index = 1; index < line.length; index += 1) {
    const a = line[index - 1]
    const b = line[index]
    const originLat = (a.lat + b.lat) / 2
    const pa = localMeters(a, originLat)
    const pb = localMeters(b, originLat)
    const pt = localMeters(target, originLat)
    const dx = pb.x - pa.x
    const dy = pb.y - pa.y
    const lengthSquared = dx * dx + dy * dy
    const ratio = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((pt.x - pa.x) * dx + (pt.y - pa.y) * dy) / lengthSquared))
    const x = pa.x + dx * ratio
    const y = pa.y + dy * ratio
    const distance = Math.hypot(pt.x - x, pt.y - y)
    if (!best || distance < best.distance) {
      best = {
        distance,
        point: { lat: a.lat + (b.lat - a.lat) * ratio, lng: a.lng + (b.lng - a.lng) * ratio },
        direction: { x: dx, y: dy },
        originLat,
        index,
      }
    }
  }
  // Callers only pass lines with >= 2 points, so the loop always sets best.
  return best as NearestOnLine
}

function orientation(p: LatLng, q: LatLng, r: LatLng): number {
  const value = (q.lng - p.lng) * (r.lat - p.lat) - (q.lat - p.lat) * (r.lng - p.lng)
  if (Math.abs(value) < 1e-18) return 0
  return value > 0 ? 1 : -1
}

function onSegment(p: LatLng, q: LatLng, r: LatLng): boolean {
  return Math.min(p.lat, r.lat) - 1e-12 <= q.lat && q.lat <= Math.max(p.lat, r.lat) + 1e-12
    && Math.min(p.lng, r.lng) - 1e-12 <= q.lng && q.lng <= Math.max(p.lng, r.lng) + 1e-12
}

function segmentsCross(p1: LatLng, p2: LatLng, p3: LatLng, p4: LatLng): boolean {
  const d1 = orientation(p3, p4, p1)
  const d2 = orientation(p3, p4, p2)
  const d3 = orientation(p1, p2, p3)
  const d4 = orientation(p1, p2, p4)
  if (d1 !== d2 && d3 !== d4) return true
  if (d1 === 0 && onSegment(p3, p1, p4)) return true
  if (d2 === 0 && onSegment(p3, p2, p4)) return true
  if (d3 === 0 && onSegment(p1, p3, p2)) return true
  if (d4 === 0 && onSegment(p1, p4, p2)) return true
  return false
}

// A snapped route can hold a thousand vertices; sampling it to a few hundred
// keeps the corridor test linear without moving the answer, because the chord
// error over that spacing stays well under the 30m corridor.
function thinLine(line: LatLng[], maxPoints: number = 240): LatLng[] {
  if (line.length <= maxPoints) return line
  const step = (line.length - 1) / (maxPoints - 1)
  const thinned: LatLng[] = []
  for (let index = 0; index < maxPoints - 1; index += 1) thinned.push(line[Math.round(index * step)])
  thinned.push(line[line.length - 1])
  return thinned
}

// The drawn route is stable across report fetches while the user pans, so its
// normalised form is cached per array identity rather than rebuilt per report.
const lineCache = new WeakMap<object, LatLng[]>()

function routeLine(routePoints: unknown): LatLng[] {
  if (Array.isArray(routePoints) && lineCache.has(routePoints)) return lineCache.get(routePoints) as LatLng[]
  const line = thinLine(normalizeLine(routePoints))
  if (Array.isArray(routePoints) && line.length >= 2) lineCache.set(routePoints, line)
  return line
}

/**
 * Does this report's geometry come within `threshold` metres of the line, or
 * cross it outright?
 *
 * `roadsOverlap()`, the cell test the map uses to cluster reports, is not usable
 * here: it samples both geometries at about one cell (5m) per step, so two
 * collinear lines sampled at different phases can share fewer than half their
 * cells and read as "no overlap" — measured on a 8.3km straight route against a
 * report laid on it, that test returned false while the report sat exactly on
 * the line. A corridor is also the question the sheet asks: not "is this the
 * same road object" but "will I ride through it".
 */
export function linesWithin(routePoints: unknown, reportPoints: unknown, threshold: number = ROUTE_CORRIDOR_METERS): boolean {
  const line = routeLine(routePoints)
  const other = normalizeLine(reportPoints)
  if (line.length < 2 || other.length < 2) return false
  if (!boundsIntersect(growBounds(boundsOf(line), threshold), boundsOf(other))) return false
  // A vertex of either polyline beside the other covers the usual case of two
  // traces of the same street.
  for (const point of other) {
    if (nearestOnLine(line, point).distance <= threshold) return true
  }
  for (const point of line) {
    if (nearestOnLine(other, point).distance <= threshold) return true
  }
  // Coarse reports (points up to 1km apart) can straddle the line with every
  // vertex further than the corridor; a crossing is on the line by definition.
  for (let index = 1; index < line.length; index += 1) {
    for (let otherIndex = 1; otherIndex < other.length; otherIndex += 1) {
      if (segmentsCross(line[index - 1], line[index], other[otherIndex - 1], other[otherIndex])) return true
    }
  }
  return false
}

// A report's usable geometry. getRoadPoints() already falls back to the report's
// own start/end pair (repeated when the report is a single point, which keeps a
// tap-report sitting on the line counted as an obstacle there).
function reportLine(report: Report): LatLng[] {
  return normalizeLine(getRoadPoints(report))
}

/**
 * Reports that sit on the drawn line, most severe first.
 *
 * Information reports are skipped: a water tap on the line is not a reason to
 * change the route.
 */
export function reportsOnRoute(routePoints: unknown, reports: Report[] | unknown, { minDifficulty = 1 }: { minDifficulty?: number } = {}): RouteReportHit[] {
  const line = routeLine(routePoints)
  if (line.length < 2 || !Array.isArray(reports) || reports.length === 0) return []
  const found: RouteReportHit[] = []
  for (const report of reports) {
    if (!report || report.report_type === 'information') continue
    const difficulty = reportDifficulty(report)
    if (difficulty < minDifficulty) continue
    const geometry = reportLine(report)
    if (geometry.length < 2) continue
    if (!linesWithin(line, geometry)) continue
    found.push({ report, difficulty, level: difficultyInfo(difficulty) })
  }
  return found.sort((a, b) => b.difficulty - a.difficulty)
}

/**
 * The finished panel's breakdown: the reports left on the line, counted per
 * level. It is pure and tested here rather than inline in the panel, because the
 * panel renders it for every finished route — a missing import in that render
 * path blanked the whole app, and a helper with a test cannot disappear the
 * same way. 快適 (0) counts: the panel answers "what is on this line", not
 * "what is dangerous on it".
 */
export function routeReportLevels(reports: Report[] = []): { level: DifficultyLevelInfo; count: number }[] {
  const counts = new Map<number, number>()
  for (const report of reports) {
    if (!report) continue
    const difficulty = reportDifficulty(report)
    counts.set(difficulty, (counts.get(difficulty) || 0) + 1)
  }
  return DIFFICULTY_LEVELS
    .map((level) => ({ level, count: counts.get(level.value) || 0 }))
    .filter(({ count }) => count > 0)
}

/** Counts for the sheet: what is on the line, by level. */
export function routeReportSummary(routePoints: unknown, reports: Report[] | unknown): {
  total: number
  blocking: number
  levels: (DifficultyLevelInfo & { count: number })[]
} {
  const onRoute = reportsOnRoute(routePoints, reports)
  const counts = new Map<number, number>()
  for (const item of onRoute) counts.set(item.difficulty, (counts.get(item.difficulty) || 0) + 1)
  return {
    total: onRoute.length,
    blocking: onRoute.filter((item) => item.difficulty >= BLOCKING_DIFFICULTY).length,
    levels: [...counts.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([difficulty, count]) => ({ ...difficultyInfo(difficulty), count })),
  }
}

/** Centroid of a report's stored geometry, falling back to its start point. */
function reportCenter(report: Report): LatLng | null {
  const points = reportLine(report)
  if (points.length === 0) {
    const start = asPoint({ lat: report?.start_lat ?? report?.lat, lng: report?.start_lng ?? report?.lng })
    return isFinitePoint(start) ? start : null
  }
  const sum = points.reduce((total, point) => ({ lat: total.lat + point.lat, lng: total.lng + point.lng }), { lat: 0, lng: 0 })
  return { lat: sum.lat / points.length, lng: sum.lng / points.length }
}

/**
 * A waypoint that pulls the line to the other side of each blocking report.
 *
 * The offset is laid perpendicular to the line at the point where the report
 * sits, on the side away from the report itself: the report occupies one side,
 * so the suggestion pushes the route past its far edge instead of through it.
 * Suggestions closer together than `clusterMeters` are merged — three reports on
 * one blocked stretch are one detour, not three stacked zig-zags.
 * `null` is returned when the line is unusable, never a fabricated point.
 */
export function detourSuggestions(routePoints: unknown, reports: Report[] | unknown, { offsetMeters = 140, clusterMeters = 220, maxSuggestions = 3 }: { offsetMeters?: number; clusterMeters?: number; maxSuggestions?: number } = {}): DetourSuggestion[] {
  const line = routeLine(routePoints)
  if (line.length < 2) return []
  const blocking = reportsOnRoute(line, reports).filter((item) => item.difficulty >= BLOCKING_DIFFICULTY)
  const raw: DetourSuggestion[] = []
  for (const item of blocking) {
    const center = reportCenter(item.report)
    if (!center) continue
    const nearest = nearestOnLine(line, center)
    if (!nearest) continue
    const length = Math.hypot(nearest.direction.x, nearest.direction.y)
    if (length === 0) continue
    // Perpendicular to the local direction, normalised in metres.
    const perp = { x: -nearest.direction.y / length, y: nearest.direction.x / length }
    const originLat = nearest.originLat
    const centerLocal = localMeters(center, originLat)
    const atLocal = localMeters(nearest.point, originLat)
    const side = (centerLocal.x - atLocal.x) * perp.x + (centerLocal.y - atLocal.y) * perp.y
    const away = side >= 0 ? -1 : 1
    const latlng = fromLocalMeters(atLocal.x + perp.x * offsetMeters * away, atLocal.y + perp.y * offsetMeters * away, originLat)
    raw.push({
      point: asPoint({ lat: latlng.lat, lng: latlng.lng }),
      difficulty: item.difficulty,
      level: item.level,
      reportIds: [item.report.id].filter(Boolean),
      distanceFromRoute: nearest.distance,
      alongRoute: nearest.index,
    })
  }
  raw.sort((a, b) => b.difficulty - a.difficulty)
  const merged: DetourSuggestion[] = []
  for (const suggestion of raw) {
    const near = merged.find((existing) => distanceMeters(existing.point, suggestion.point) <= clusterMeters)
    if (near) {
      near.reportIds = [...new Set([...near.reportIds, ...suggestion.reportIds])]
      continue
    }
    if (merged.length >= maxSuggestions) break
    merged.push(suggestion)
  }
  return merged
}
