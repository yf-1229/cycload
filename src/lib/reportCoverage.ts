// Client-side report coverage grid: which ~1.1km cells of the current viewport
// hold community road reports. Derived exclusively from the reports the map has
// already loaded, so the overlay costs no request of its own and its rectangle
// count is bounded by the loaded page (the same 200-report budget as the map).
// Cells with no loaded report are NOT "no data" — the viewport may not be fully
// paged in — which is why the legend says 読み込み済みの分のみ and never
// renders empty cells as surveyed-zero.

import type { ClusterPoint, CoverageCell, DifficultyLevelInfo, Report } from './types.ts'

export const COVERAGE_CELL_DEGREES = 0.01

/**
 * @returns one rectangle per cell that holds at least one road report. Information
 * reports are excluded: coverage means "streets with difficulty data".
 */
export function reportCoverageCells(reports: Report[]): CoverageCell[] {
  const counts = new Map()
  for (const report of reports) {
    if (!report || report.report_type === 'information') continue
    const lat = Number(report.lat)
    const lng = Number(report.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const key = `${Math.floor(lat / COVERAGE_CELL_DEGREES)}:${Math.floor(lng / COVERAGE_CELL_DEGREES)}`
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const cells: CoverageCell[] = []
  for (const [key, count] of counts) {
    const [latIndex, lngIndex] = key.split(':').map(Number)
    cells.push({
      south: latIndex * COVERAGE_CELL_DEGREES,
      west: lngIndex * COVERAGE_CELL_DEGREES,
      north: (latIndex + 1) * COVERAGE_CELL_DEGREES,
      east: (lngIndex + 1) * COVERAGE_CELL_DEGREES,
      count,
    })
  }
  return cells
}

/** Fill opacity for a cell: 0.08 for a single report, saturating at eight. */
export function coverageOpacity(count: number): number {
  return 0.08 + (Math.min(Math.max(count, 0), 8) / 8) * 0.22
}

/**
 * Low-zoom summary: one point per ~1.1km cell that holds road reports, carrying
 * the count and the worst level in that cell. Colours are the report ramp's own,
 * never a new palette: this is a reading of the same data, not a new layer of
 * meaning. Information reports are excluded, exactly as the coverage grid does.
 */
export function reportClusterPoints(reports: Report[], levels: DifficultyLevelInfo[]): ClusterPoint[] {
  const worstOf = new Map<string, { lat: number; lng: number; count: number; difficulty: number; latIndex: number; lngIndex: number }>()
  for (const report of reports) {
    if (!report || report.report_type === 'information') continue
    const lat = Number(report.lat)
    const lng = Number(report.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const difficulty = Math.max(0, Math.min(4, Math.round(Number(report.average_difficulty ?? report.difficulty) || 0)))
    const key = `${Math.floor(lat / COVERAGE_CELL_DEGREES)}:${Math.floor(lng / COVERAGE_CELL_DEGREES)}`
    const entry = worstOf.get(key) || { lat: 0, lng: 0, count: 0, difficulty: -1, latIndex: 0, lngIndex: 0 }
    const [latIndex, lngIndex] = key.split(':').map(Number)
    entry.count += 1
    entry.lat = lat
    entry.lng = lng
    entry.latIndex = latIndex
    entry.lngIndex = lngIndex
    entry.difficulty = Math.max(entry.difficulty, difficulty)
    worstOf.set(key, entry)
  }
  const points: ClusterPoint[] = []
  for (const entry of worstOf.values()) {
    const level = (levels || []).find((candidate) => candidate.value === entry.difficulty)
    points.push({
      lat: (entry.latIndex + 0.5) * COVERAGE_CELL_DEGREES,
      lng: (entry.lngIndex + 0.5) * COVERAGE_CELL_DEGREES,
      count: entry.count,
      difficulty: entry.difficulty,
      color: level ? level.color : '#111111',
    })
  }
  return points
}
