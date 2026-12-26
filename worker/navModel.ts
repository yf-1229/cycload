import { distanceMeters } from '../src/lib/distance.ts'
import { getRoadPoints } from '../src/lib/roadGeometry.ts'
import { roadsOverlap } from '../src/lib/reportAggregation.ts'
import type { Report } from '../src/lib/types.ts'

// Penalties requested from POST /api/nav/route, per docs/superpowers/specs
// 2026-11-01-android-navigation-design.md §5.1–5.4. The GraphHopper `priority`
// is capped at 1.0, so comfort can only ever be expressed by lowering it, and a
// report that would be a no-op (factor 1.0) is dropped before it costs one of
// the area slots.
export const NAV_AREA_BUFFER_METERS = 12
export const NAV_AREA_SPLIT_METERS = 1000
export const MAX_NAV_AREAS = 50
export const MAX_NAV_ROUTE_METERS = 50 * 1000
export const MAX_NAV_PERSONAL_AVOID = 100
export const MAX_NAV_PERSONAL_AVOID_POINTS = 20
export const NAV_PERSONAL_AVOID_FACTOR = 0.05
export const NAV_PERSONAL_BLOCK_FACTOR = 0
// OSM-tag comfort that does not depend on community reports. The GraphHopper
// server must import these encoded values (smoothness, surface, track_type,
// road_class) or the request is rejected upstream.
export const NAV_OSM_COMFORT_PRIORITY = [
  { if: 'smoothness == BAD || smoothness == VERY_BAD || smoothness == IMPASSABLE', multiply_by: '0.3' },
  { if: 'surface == GRAVEL || surface == DIRT || surface == GRASS || surface == SAND || surface == UNPAVED', multiply_by: '0.5' },
  { if: 'track_type == GRADE4 || track_type == GRADE5', multiply_by: '0.4' },
  { if: 'road_class == STEPS', multiply_by: '0' },
]

// A [lat, lng] pair, the orientation used for report geometry everywhere in
// the app (GraphHopper's GeoJSON [lng, lat] order is only used at the wire edge).
export type NavPoint = [number, number]

// A D1 row from the reports table as buildNavCustomModel consumes it. Only an
// index signature: D1 rows are Record<string, unknown> and each field is
// re-validated at the point of use.
export interface NavReport {
  [key: string]: unknown
}

// A rider-supplied personal avoid: { points: NavPoint[], mode: 'avoid' | 'block' }.
export interface NavPersonalAvoid {
  points: NavPoint[]
  mode: 'avoid' | 'block'
}

interface NavCandidate {
  id: unknown
  points: NavPoint[]
  factor: number
  proxy: { road_geometry: NavPoint[] }
}

interface ReportCluster {
  representative: NavCandidate
  members: NavCandidate[]
}

interface NavAreaFeature {
  key: string
  factor: number
  reportId: unknown
  feature: {
    type: 'Feature'
    id: string
    properties: Record<string, never>
    geometry: { type: 'Polygon'; coordinates: NavPoint[][] }
  }
}

export interface NavCustomModel {
  custom_model: {
    priority: { if: string; multiply_by: string }[]
    areas: { type: 'FeatureCollection'; features: NavAreaFeature['feature'][] }
  }
  applied_report_ids: unknown[]
}

const NAV_DIFFICULTY_BASE_FACTORS = [1, 0.75, 0.35, 0.1]
const METERS_PER_DEGREE_LAT = 111320

// Confidence softening (§5.1): a single report must not seal a road, so the
// penalty is weakened by the number of *other* people who confirmed it in the
// last 30 days. The submitter's own automatic confirmation is always present,
// so it is subtracted. Only 通れない (4) can ever reach a hard 0.
export function navPenaltyFactor(difficultyLevel: unknown, confirmationCount: unknown): number {
  const level = Number(difficultyLevel)
  const count = Math.max(0, Number(confirmationCount) || 0)
  if (!Number.isInteger(level) || level < 0 || level > 4) return 1
  const n = Math.max(0, count - 1)
  if (level === 4) return n >= 2 ? 0 : n === 1 ? 0.05 : 0.15
  const base = NAV_DIFFICULTY_BASE_FACTORS[level]
  if (base >= 1) return 1
  const strength = Math.min(1, 0.6 + 0.15 * n)
  return 1 - (1 - base) * strength
}

// A 10km road report buffered as one polygon would swallow parallel streets, so
// geometry is split into ~1km chunks that are buffered individually (§5.2). Road
// reports already have ≤1km point spacing, so chunks only break *between*
// points and keep their endpoints shared.
export function splitPolyline(points: NavPoint[], maxMeters = NAV_AREA_SPLIT_METERS): NavPoint[][] {
  const chunks: NavPoint[][] = []
  let current: NavPoint[] = [points[0]]
  let length = 0
  for (let index = 1; index < points.length; index++) {
    const step = distanceMeters(points[index - 1], points[index])
    if (current.length > 1 && length + step > maxMeters) {
      chunks.push(current)
      current = [points[index - 1]]
      length = 0
    }
    current.push(points[index])
    length += step
  }
  if (current.length > 1) chunks.push(current)
  return chunks
}

function roundDegrees(value: number): number {
  return Number(value.toFixed(7))
}

// A thin offset ring around a polyline, built in a local flat projection around
// the polyline midpoint. GraphHopper areas must be closed GeoJSON polygons of
// [lng, lat] points. Interior vertices average the two adjacent segment
// normals (flat miter); a degenerate average (a line doubling back on itself)
// falls back to the previous normal rather than collapsing to zero width.
export function bufferedRing(points: NavPoint[], radiusMeters = NAV_AREA_BUFFER_METERS): NavPoint[] {
  const midLat = points[Math.floor(points.length / 2)][0]
  const midLng = points[Math.floor(points.length / 2)][1]
  const metersPerLng = METERS_PER_DEGREE_LAT * Math.max(0.1, Math.cos((midLat * Math.PI) / 180))
  const local = points.map(([lat, lng]): [number, number] => [(lng - midLng) * metersPerLng, (lat - midLat) * METERS_PER_DEGREE_LAT])
  const left: NavPoint[] = []
  const right: NavPoint[] = []
  let previousNormal: [number, number] | null = null
  for (let index = 0; index < local.length; index++) {
    const normals: [number, number][] = []
    if (index > 0) {
      const dx = local[index][0] - local[index - 1][0]
      const dy = local[index][1] - local[index - 1][1]
      const length = Math.hypot(dx, dy)
      if (length > 0) normals.push([-dy / length, dx / length])
    }
    if (index < local.length - 1) {
      const dx = local[index + 1][0] - local[index][0]
      const dy = local[index + 1][1] - local[index][1]
      const length = Math.hypot(dx, dy)
      if (length > 0) normals.push([-dy / length, dx / length])
    }
    if (normals.length === 0) normals.push(previousNormal || [-1, 0])
    let nx = normals.reduce((sum, normal) => sum + normal[0], 0)
    let ny = normals.reduce((sum, normal) => sum + normal[1], 0)
    const length = Math.hypot(nx, ny)
    if (length > 0.000001) { nx /= length; ny /= length } else if (previousNormal) { [nx, ny] = previousNormal }
    else { nx = -1; ny = 0 }
    previousNormal = [nx, ny]
    left.push([midLng + (local[index][0] - nx * radiusMeters) / metersPerLng, midLat + (local[index][1] - ny * radiusMeters) / METERS_PER_DEGREE_LAT])
    right.push([midLng + (local[index][0] + nx * radiusMeters) / metersPerLng, midLat + (local[index][1] + ny * radiusMeters) / METERS_PER_DEGREE_LAT])
  }
  const ring = [...left, ...right.reverse()]
  ring.push(ring[0])
  return ring.map(([lng, lat]): NavPoint => [roundDegrees(lng), roundDegrees(lat)])
}

function personalAvoidFactor(mode: unknown): number {
  return mode === 'block' ? NAV_PERSONAL_BLOCK_FACTOR : NAV_PERSONAL_AVOID_FACTOR
}

// Overlapping reports must be clustered before they reach GraphHopper (§5.2):
// matching areas multiply their priorities, so two stacked 避けたい reports would
// become 0.35 × 0.35 = 0.12, effectively 通れない. One cluster keeps only its
// strongest factor and shape.
function clusterReports(candidates: NavCandidate[]): ReportCluster[] {
  const clusters: ReportCluster[] = []
  for (const candidate of candidates) {
    const cluster = clusters.find((existing) => roadsOverlap(candidate.proxy, existing.representative.proxy))
    if (cluster) cluster.members.push(candidate)
    else clusters.push({ representative: candidate, members: [candidate] })
  }
  return clusters
}

function areaFeature(key: string, points: NavPoint[], factor: number, reportId: unknown = null): NavAreaFeature {
  return {
    key,
    factor,
    reportId,
    feature: {
      type: 'Feature',
      id: key,
      properties: {},
      geometry: { type: 'Polygon', coordinates: [bufferedRing(points)] },
    },
  }
}

// Reports are rows from D1 with parsed `road_geometry`, `difficulty_level`,
// `confirmation_count` (last 30 days), `report_type` and `moderation_status`.
// Personal avoids are [{ points, mode: 'avoid' | 'block' }]. Returns the
// GraphHopper `custom_model` and the ids of the reports whose geometry actually
// made it past the area cap (the app shows 考慮した報告 N件 from this).
export function buildNavCustomModel(reports: NavReport[], personalAvoids: NavPersonalAvoid[] = []): NavCustomModel {
  const candidates: NavCandidate[] = []
  for (const report of reports) {
    if (report.report_type !== 'road' || report.moderation_status !== 'published') continue
    // D1 rows arrive as NavReport; src/lib expects its own Report shape.
    const points = getRoadPoints(report as unknown as Report)
    if (points.length < 2) continue
    const factor = navPenaltyFactor(report.difficulty_level, report.confirmation_count)
    if (factor >= 1) continue
    candidates.push({ id: report.id, points, factor, proxy: { road_geometry: points } })
  }
  candidates.sort((a, b) => a.factor - b.factor || ((a.id as string) < (b.id as string) ? -1 : 1))

  const clusters = clusterReports(candidates)
  const reportAreas: NavAreaFeature[] = []
  for (const cluster of clusters) {
    for (const chunk of splitPolyline(cluster.representative.points)) {
      reportAreas.push(areaFeature(`report${reportAreas.length}`, chunk, cluster.representative.factor, cluster.representative.id))
    }
  }

  // Personal avoids are the rider's explicit will, so they claim their area
  // slots first; reports fill whatever slots are left of the cap.
  const areas: NavAreaFeature[] = []
  for (const avoid of personalAvoids) {
    if (areas.length >= MAX_NAV_AREAS) break
    if (!Array.isArray(avoid?.points) || avoid.points.length < 2) continue
    areas.push(areaFeature(`avoid${areas.length}`, avoid.points, personalAvoidFactor(avoid.mode)))
  }
  const appliedReportIds: unknown[] = []
  for (const area of reportAreas) {
    if (areas.length >= MAX_NAV_AREAS) break
    areas.push(area)
    if (area.reportId != null && !appliedReportIds.includes(area.reportId)) appliedReportIds.push(area.reportId)
  }

  const customModel: NavCustomModel['custom_model'] = {
    priority: [
      ...NAV_OSM_COMFORT_PRIORITY,
      ...areas.map((area) => ({ if: `in_${area.key}`, multiply_by: String(Number(area.factor.toFixed(4))) })),
    ],
    areas: { type: 'FeatureCollection', features: areas.map((area) => area.feature) },
  }
  return {
    custom_model: customModel,
    applied_report_ids: appliedReportIds,
  }
}
