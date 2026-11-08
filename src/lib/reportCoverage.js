// Client-side report coverage grid: which ~1.1km cells of the current viewport
// hold community road reports. Derived exclusively from the reports the map has
// already loaded, so the overlay costs no request of its own and its rectangle
// count is bounded by the loaded page (the same 200-report budget as the map).
// Cells with no loaded report are NOT "no data" — the viewport may not be fully
// paged in — which is why the legend says 読み込み済みの分のみ and never
// renders empty cells as surveyed-zero.

export const COVERAGE_CELL_DEGREES = 0.01

/**
 * @returns {{ south: number, west: number, north: number, east: number, count: number }[]}
 * one rectangle per cell that holds at least one road report. Information
 * reports are excluded: coverage means "streets with difficulty data".
 */
export function reportCoverageCells(reports) {
  const counts = new Map()
  for (const report of reports) {
    if (!report || report.report_type === 'information') continue
    const lat = Number(report.lat)
    const lng = Number(report.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const key = `${Math.floor(lat / COVERAGE_CELL_DEGREES)}:${Math.floor(lng / COVERAGE_CELL_DEGREES)}`
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const cells = []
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
export function coverageOpacity(count) {
  return 0.08 + (Math.min(Math.max(count, 0), 8) / 8) * 0.22
}
