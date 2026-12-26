import { getRoadPoints, getUsageLabel } from './roadGeometry.ts'
import type { Bounds, Report, RoadGeometrySource } from './types.ts'

const RECENT_DAYS = 30
const SIGNIFICANT_CHANGE_THRESHOLD = 1
const MIN_RECENT_REPORTS = 2
const COORD_PRECISION = 5
export const ROAD_CELL_DEGREES = 0.00005

export function roadCellKey(lat: number, lng: number): string {
  return `${Math.round(lat / ROAD_CELL_DEGREES)}:${Math.round(lng / ROAD_CELL_DEGREES)}`
}

function roundCoord(value: unknown): string {
  return Number(value).toFixed(COORD_PRECISION)
}

function parseReportDate(value: unknown): number {
  const date = value ? new Date(value as string) : null
  const time = date?.getTime()
  // Number.isFinite is not a type guard; time is number here whenever it is finite.
  return Number.isFinite(time) ? (time as number) : 0
}

function average(values: number[]): number {
  if (!values.length) return 0
  const total = values.reduce((sum, value) => sum + value, 0)
  return total / values.length
}

function reportKey(report: Report): string {
  const startLat = Number(report.start_lat ?? report.lat)
  const startLng = Number(report.start_lng ?? report.lng)
  const endLat = Number(report.end_lat ?? startLat)
  const endLng = Number(report.end_lng ?? startLng)
  return [
    roundCoord(startLat),
    roundCoord(startLng),
    roundCoord(endLat),
    roundCoord(endLng),
  ].join(':')
}

// roadsOverlap() recomputes both sides on every pairwise comparison, so the cost
// of one aggregation is O(n^2) geometry walks. Cache per report object: the
// reports array is rebuilt on every map move, so a WeakMap keyed by the report
// never leaks and still collapses ~20k recomputations into one per report.
// The bounding box is cached alongside because a road report may now be 10km of
// up to 500 points, and two segments that share 50% of their cells always
// overlap in space — so the box test rejects almost every pair for free.
interface RoadCellEntry {
  cells: Set<string>
  bounds: Bounds
}

const cellCache = new WeakMap<RoadGeometrySource, RoadCellEntry>()

function roadCellsAndBounds(report: RoadGeometrySource): RoadCellEntry {
  if (cellCache.has(report)) return cellCache.get(report) as RoadCellEntry
  const points = getRoadPoints(report)
  const cells = new Set<string>()
  const bounds: Bounds = { south: Infinity, west: Infinity, north: -Infinity, east: -Infinity }
  for (const [lat, lng] of points) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    if (lat < bounds.south) bounds.south = lat
    if (lat > bounds.north) bounds.north = lat
    if (lng < bounds.west) bounds.west = lng
    if (lng > bounds.east) bounds.east = lng
  }
  for (let index = 1; index < points.length; index++) {
    const [startLat, startLng] = points[index - 1].map(Number)
    const [endLat, endLng] = points[index].map(Number)
    if (![startLat, startLng, endLat, endLng].every(Number.isFinite)) continue
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(endLat - startLat), Math.abs(endLng - startLng)) / ROAD_CELL_DEGREES))
    for (let step = 0; step <= steps; step++) {
      const ratio = step / steps
      cells.add(roadCellKey(startLat + (endLat - startLat) * ratio, startLng + (endLng - startLng) * ratio))
    }
  }
  const entry = { cells, bounds }
  cellCache.set(report, entry)
  return entry
}

export function roadCells(report: RoadGeometrySource): Set<string> {
  return roadCellsAndBounds(report).cells
}

function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return !(a.north < b.south || b.north < a.south || a.east < b.west || b.east < a.west)
}

export function roadsOverlap(a: RoadGeometrySource, b: RoadGeometrySource): boolean {
  const aEntry = roadCellsAndBounds(a), bEntry = roadCellsAndBounds(b)
  if (!boundsIntersect(aEntry.bounds, bEntry.bounds)) return false
  const aCells = aEntry.cells, bCells = bEntry.cells
  const [smaller, larger] = aCells.size <= bCells.size ? [aCells, bCells] : [bCells, aCells]
  let shared = 0
  for (const cell of smaller) if (larger.has(cell)) shared++
  return smaller.size > 0 && shared >= Math.min(3, smaller.size) && shared / smaller.size >= 0.5
}

export function aggregateReports(reports: Report[]): { aggregatedReports: Report[] } {
  const groups: Report[][] = []
  const now = Date.now()
  const cutoff = now - RECENT_DAYS * 24 * 60 * 60 * 1000

  const informationReports = reports.filter((report) => report.report_type === 'information')
  for (const report of reports.filter((item) => item.report_type !== 'information' && getUsageLabel(item) !== 'unused')) {
    // ponytail: the pairwise scan stays cheap because roadCells() is memoized above;
    // move clustering server-side only if a single viewport ever holds thousands of reports.
    const group = groups.find((items) => items.some((item) => roadsOverlap(report, item)))
    if (group) group.push(report)
    else groups.push([report])
  }

  const aggregatedReports: Report[] = []

  for (const group of groups) {
    const sorted = group.slice().sort((a, b) => parseReportDate(b.created_at) - parseReportDate(a.created_at))
    const recentReports = sorted.filter((report) => parseReportDate(report.created_at) >= cutoff)
    const recentSelection = recentReports.length
      ? recentReports
      : sorted.slice(0, Math.min(sorted.length, MIN_RECENT_REPORTS))

    const overallAvg = average(sorted.map((report) => Number(report.difficulty)))
    const recentAvg = average(recentSelection.map((report) => Number(report.difficulty)))

    let effectiveReports = sorted
    let discardedReports: Report[] = []

    if (
      recentSelection.length >= MIN_RECENT_REPORTS &&
      Math.abs(recentAvg - overallAvg) >= SIGNIFICANT_CHANGE_THRESHOLD
    ) {
      const recentIds = new Set(recentSelection.map((report) => report.id))
      discardedReports = sorted.filter((report) => !recentIds.has(report.id))
      effectiveReports = recentSelection
    }

    const displayAvg = average(effectiveReports.map((report) => Number(report.difficulty)))
    const roundedAvg = Math.round(displayAvg)
    const roundedRecent = recentSelection.length ? Math.round(recentAvg) : null
    const representative = effectiveReports[0]

    aggregatedReports.push({
      ...representative,
      id: `agg-${reportKey(representative)}`,
      difficulty: roundedAvg,
      average_difficulty: roundedAvg,
      recent_average: roundedRecent,
      // Spreading the representative report would show one person's confirmations
      // for the whole segment, so take the best-supported count in the group, and
      // for the freshness line the group's latest confirmation (ISO strings sort).
      confirmation_count: Math.max(0, ...sorted.map((report) => Number(report.confirmation_count || 0))),
      last_confirmed_at: sorted.reduce((latest, report) => {
        const value = report.last_confirmed_at
        return typeof value === 'string' && value > latest ? value : latest
      }, '') || null,
      reports_count: sorted.length,
      recent_count: recentSelection.length,
      discarded_count: discardedReports.length,
      is_aggregated: sorted.length > 1,
      source_reports: sorted,
    })
  }

  return {
    aggregatedReports: [...informationReports, ...aggregatedReports],
  }
}
