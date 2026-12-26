import { getRoadPoints } from '../src/lib/roadGeometry.ts'
import { rankCandidates } from '../src/lib/routeScoring.ts'
import type { Report } from '../src/lib/types.ts'
import { MAX_NAV_ROUTE_METERS } from './navModel.ts'

// OSRM alternative-based navigation (issue #41). The route is still the
// router's own line; scoring only chooses between the alternatives it returned,
// so the community-report model is not a second routing engine.
export const NAV_OSRM_ALTERNATIVES = 3
export const NAV_OSRM_UA = 'cycload/1.0 (+https://yf-1229.github.io/cycload/)'

// nav-core's turnText() only gives words to -3..3, 5 and 6. Everything here is
// chosen to hit one of those signs; the ones with no phrase (U-turn, ramps,
// leaving a roundabout) are deliberate design decisions documented in the PR.
// [lng, lat] as OSRM/GeoJSON emits them (the reverse of the app's NavPoint).
type LngLat = [number, number]
type LatLng = [number, number]

interface OsrmGeometry {
  type?: unknown
  coordinates?: unknown
}

interface OsrmManeuver {
  type?: unknown
  modifier?: unknown
  location?: unknown
}

interface OsrmStep {
  name?: unknown
  ref?: unknown
  destinations?: unknown
  distance?: unknown
  maneuver?: OsrmManeuver
}

interface OsrmRoute {
  geometry?: OsrmGeometry
  legs?: unknown
  distance?: unknown
  duration?: unknown
}

interface OsrmCandidate {
  points: LatLng[]
  steps: OsrmStep[]
  distance: number
  route: OsrmRoute
}

// One ranked alternative as returned by src/lib's rankCandidates (untyped
// there, so the worker restates the two fields it reads and casts the call).
interface RankedRoute extends OsrmCandidate {
  overlaps: { mode?: unknown }[]
}

export interface OsrmNavInstruction {
  sign: number
  street_name: string | null
  distance: number
  interval: [number, number]
}

export interface OsrmNavPath {
  points: { type: 'LineString'; coordinates: LngLat[] }
  distance: number
  time: number
  instructions: OsrmNavInstruction[]
}

type WarnFn = (message: string) => void

const MODIFIER_SIGNS: Record<string, number> = {
  uturn: -3,
  'sharp left': -3,
  left: -2,
  'slight left': -1,
  straight: 0,
  'slight right': 1,
  right: 2,
  'sharp right': 3,
}

function modifierSign(modifier: unknown): number | null {
  if (modifier == null) return 0
  const key = String(modifier).toLowerCase()
  return Object.hasOwn(MODIFIER_SIGNS, key) ? MODIFIER_SIGNS[key] : null
}

/**
 * OSRM maneuver → GraphHopper instruction sign, or null when the pair is not
 * in the table (the caller logs the raw values and falls back to straight).
 *
 * depart 0 / arrive 4 match GraphHopper. Roundabout entry is 6. OSRM has no
 * keep-left/keep-right type; forks and merges carry a side modifier and use
 * the same turn signs. U-turn has no phrase in nav-core, so it maps to -3
 * (急左折) rather than silently straight; ramp and roundabout-exit steps map to
 * 0 (直進) with the linked road name, because "continue onto X" is what the
 * rider actually does there.
 */
export function maneuverSign(type: unknown, modifier: unknown): number | null {
  const kind = typeof type === 'string' ? type.toLowerCase() : ''
  switch (kind) {
    case 'depart':
      return 0
    case 'arrive':
      return 4
    case 'roundabout':
    case 'rotary':
    case 'roundabout turn':
      return 6
    case 'exit roundabout':
    case 'exit rotary':
    case 'on ramp':
    case 'off ramp':
      return 0
    case 'notification':
    case 'new name':
    case 'continue':
      return modifierSign(modifier)
    case 'turn':
    case 'fork':
    case 'merge':
    case 'end of road':
      return modifierSign(modifier)
    default:
      return null
  }
}

function finitePair(value: unknown): LngLat | null {
  if (!Array.isArray(value) || value.length < 2) return null
  const lng = Number(value[0])
  const lat = Number(value[1])
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  return [lng, lat]
}

// OSRM geometry is GeoJSON [lng, lat], the same order GraphHopper `points`
// uses. Consecutive duplicates are dropped so instruction intervals always
// move forward.
function linePoints(geometry: OsrmGeometry | null | undefined): LngLat[] {
  if (geometry?.type !== 'LineString' || !Array.isArray(geometry.coordinates)) return []
  const points: LngLat[] = []
  for (const pair of geometry.coordinates) {
    const point = finitePair(pair)
    if (!point) continue
    const last = points.at(-1)
    if (last && last[0] === point[0] && last[1] === point[1]) continue
    points.push(point)
  }
  return points
}

function linePointsLatLng(geometry: OsrmGeometry | null | undefined): LatLng[] {
  return linePoints(geometry).map(([lng, lat]): LatLng => [lat, lng])
}

function streetName(step: OsrmStep): string | null {
  for (const value of [step?.name, step?.ref, step?.destinations]) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

// Step maneuver locations are vertices of the full geometry. A forward scan
// keeps loops (the same coordinate visited twice) on the correct pass; a
// nearest-point fallback covers rounding differences in the upstream payload.
function locateIndex(points: LngLat[], location: unknown, cursor: number): number {
  const target = finitePair(location)
  if (!target) return cursor
  for (let index = cursor; index < points.length; index++) {
    if (points[index][0] === target[0] && points[index][1] === target[1]) return index
  }
  let best = cursor
  let bestDistance = Infinity
  for (let index = cursor; index < points.length; index++) {
    const dx = points[index][0] - target[0]
    const dy = points[index][1] - target[1]
    const distance = dx * dx + dy * dy
    if (distance < bestDistance) {
      bestDistance = distance
      best = index
    }
  }
  return best
}

/**
 * Convert one OSRM route into the `paths[0]` shape the Android client reads.
 * `points` stays GeoJSON [lng, lat]; `time` is milliseconds like GraphHopper
 * (RouteModel divides by 1000); each instruction's `interval` indexes the
 * `points` array and carries the maneuver's sign, street name and distance.
 */
export function buildOsrmNavPath(route: OsrmRoute, { warn = console.warn }: { warn?: WarnFn } = {}): OsrmNavPath {
  const points = linePoints(route?.geometry)
  const steps: OsrmStep[] = []
  for (const leg of Array.isArray(route?.legs) ? route.legs : []) {
    for (const step of Array.isArray(leg?.steps) ? leg.steps : []) steps.push(step)
  }
  let cursor = 0
  const entries = steps.map((step) => {
    const index = locateIndex(points, step?.maneuver?.location, cursor)
    cursor = Math.max(cursor, index)
    return { step, start: index }
  })
  const instructions: OsrmNavInstruction[] = entries.map(({ step, start }, index) => {
    const type = step?.maneuver?.type ?? null
    const modifier = step?.maneuver?.modifier ?? null
    let sign = maneuverSign(type, modifier)
    if (sign == null) {
      warn(JSON.stringify({
        message: 'Nav maneuver has no nav-core sign; using straight',
        type,
        modifier,
        name: streetName(step),
      }))
      sign = 0
    }
    const nextStart = index + 1 < entries.length ? entries[index + 1].start : points.length - 1
    return {
      sign,
      street_name: streetName(step),
      distance: Number.isFinite(Number(step?.distance)) ? Number(step.distance) : 0,
      interval: [start, Math.max(start, nextStart)],
    }
  })
  return {
    points: { type: 'LineString', coordinates: points },
    distance: Number.isFinite(Number(route?.distance)) ? Number(route.distance) : 0,
    time: Math.round((Number.isFinite(Number(route?.duration)) ? Number(route.duration) : 0) * 1000),
    instructions,
  }
}

function candidateFromRoute(route: OsrmRoute): OsrmCandidate | null {
  const points = linePointsLatLng(route?.geometry)
  if (points.length < 2) return null
  const steps: OsrmStep[] = []
  for (const leg of Array.isArray(route?.legs) ? route.legs : []) {
    for (const step of Array.isArray(leg?.steps) ? leg.steps : []) steps.push(step)
  }
  return {
    points,
    steps,
    distance: Number.isFinite(Number(route?.distance)) ? Number(route.distance) : 0,
    route,
  }
}

// Personal avoids cannot be expressed to OSRM, so they enter the same scoring
// pass as community reports: `avoid` is a strong weight (difficulty 3), `block`
// is the same veto as 通れない (difficulty 4). `block` therefore rejects the
// candidate unless every alternative is blocked, in which case the least-bad
// line is still returned and logged.
function personalAvoidReports(personalAvoids: unknown): { id: string; difficulty: number; mode: string; personal: boolean; road_geometry: { points: unknown } }[] {
  return (Array.isArray(personalAvoids) ? personalAvoids : []).map((avoid, index) => ({
    id: `personal-avoid-${index}`,
    difficulty: avoid?.mode === 'block' ? 4 : 3,
    mode: avoid?.mode === 'block' ? 'block' : 'avoid',
    personal: true,
    road_geometry: { points: avoid?.points },
  }))
}

/**
 * Score every OSRM alternative and return the best one. Reports are rows from
 * D1; their geometry is already parsed. `applied_report_ids` lists the reports
 * that entered the scoring model (all usable rows around the from→to box), the
 * same meaning as the GraphHopper mode's model-applied ids. The app still
 * decides 経路上に残った報告 from the chosen line itself.
 */
export function selectOsrmRoute(routes: unknown, reports: unknown[] = [], personalAvoids: unknown = [], { warn = console.warn }: { warn?: WarnFn } = {}): { selected: RankedRoute | null; applied_report_ids: unknown[]; overLimit: number } {
  const candidates: OsrmCandidate[] = []
  let overLimit = 0
  for (const route of Array.isArray(routes) ? routes : []) {
    const candidate = candidateFromRoute(route)
    if (!candidate) continue
    if (candidate.distance > MAX_NAV_ROUTE_METERS) {
      overLimit++
      continue
    }
    candidates.push(candidate)
  }
  const usableReports = (Array.isArray(reports) ? reports : [])
    .filter((report) => getRoadPoints(report as Report).length >= 2)
    .map((report) => ({ ...(report as Report), difficulty: (report as Report).difficulty ?? (report as Report).difficulty_level }))
  const appliedReportIds: unknown[] = []
  for (const report of usableReports) {
    if (report.id != null && !appliedReportIds.includes(report.id)) appliedReportIds.push(report.id)
  }
  // rankCandidates comes from the still-untyped src/lib (its params infer as
  // never[] there), so the call goes through a restated signature; runtime is
  // unchanged and the result still carries route/overlaps from scoreCandidate.
  const rank = rankCandidates as unknown as (candidates: OsrmCandidate[], reports: unknown[], preference: string) => RankedRoute[]
  const ranked = rank(candidates, [...usableReports, ...personalAvoidReports(personalAvoids)], 'recommended')
  const selected = ranked[0] ?? null
  if (selected?.overlaps?.some((report) => report.mode === 'block')) {
    warn(JSON.stringify({ message: 'Nav every OSRM alternative crosses a personal block; using the least-bad line', alternatives: ranked.length }))
  }
  return { selected, applied_report_ids: appliedReportIds, overLimit }
}
