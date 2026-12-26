import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregateReports, roadsOverlap, roadCells } from './reportAggregation.ts'
import type { Report } from './types.ts'

// The fixtures are road reports without lat/lng (they carry start/end instead),
// so the helper's return is cast to Report.
function report(id: string, points: number[][]): Report {
  const [start, end] = [points[0], points.at(-1)!]
  return { id, report_type: 'road', difficulty: 2, created_at: '2026-09-01T00:00:00Z', start_lat: start[0], start_lng: start[1], end_lat: end[0], end_lng: end[1], road_geometry: points } as unknown as Report
}

test('overlapping road geometry groups nearby selections but not crossings', () => {
  const full = report('full', [[35, 139], [35, 139.001]])
  const middle = report('middle', [[35, 139.0002], [35, 139.0008]])
  const crossing = report('crossing', [[34.9995, 139.0005], [35.0005, 139.0005]])
  assert.equal(roadsOverlap(full, middle), true)
  assert.equal(roadsOverlap(full, crossing), false)
  const { aggregatedReports } = aggregateReports([full, middle, crossing])
  assert.equal(aggregatedReports.length, 2)
  assert.equal(aggregatedReports.find((item: Report) => item.reports_count === 2)?.source_reports!.length, 2)
})

test('road cells are memoized per report so repeated comparisons stay cheap', () => {
  const one = report('one', [[35, 139], [35, 139.001]])
  assert.equal(roadCells(one), roadCells(one))
  assert.equal(roadsOverlap(one, one), true)
})

test('a bounding box test rejects distant roads without changing any verdict', () => {
  const here = report('here', [[35, 139], [35, 139.01]])
  const far = report('far', [[36, 140], [36, 140.01]])
  // Disjoint boxes can never share cells.
  assert.equal(roadsOverlap(here, far), false)
  // Touching boxes must still be decided by the cells, not by the box.
  const crossing = report('crossing', [[35.0005, 138.99], [35.0005, 138.995]])
  assert.equal(roadsOverlap(here, crossing), false)
  const overlapping = report('overlapping', [[35, 139.005], [35, 139.015]])
  assert.equal(roadsOverlap(here, overlapping), true)
})

test('long road reports still group by overlap', () => {
  // 10km of points, the maximum a road report may claim. b sits 0.9m from a,
  // well inside one grid cell, so the two must group; c is 1 degree away.
  const long = (id: string, offset: number) => {
    const points = Array.from({ length: 201 }, (_, index) => [35 + index * 0.00045, 139 + offset + index * 0.0006])
    return report(id, points)
  }
  const { aggregatedReports } = aggregateReports([long('a', 0), long('b', 0.00001), long('c', 1)])
  assert.equal(aggregatedReports.length, 2)
  assert.equal(aggregatedReports.find((item: Report) => item.reports_count === 2)?.source_reports!.length, 2)
})

test('an aggregated segment reports the best supported confirmation count, not one contributor', () => {
  const lonely = { ...report('lonely', [[35, 139], [35, 139.001]]), confirmation_count: 0 }
  const verified = { ...report('verified', [[35, 139.0002], [35, 139.0008]]), confirmation_count: 3 }
  const { aggregatedReports } = aggregateReports([lonely, verified])
  const merged = aggregatedReports.find((item: Report) => item.reports_count === 2)
  assert.equal(merged!.source_reports!.length, 2)
  assert.equal(merged!.confirmation_count, 3)
})

test('a fresh extreme report is not averaged away, and the recent average is kept for display', () => {
  const stale = Array.from({ length: 4 }, (_, index) => ({ ...report(`stale${index}`, [[35 + index * .002, 139], [35 + index * .002 + .001, 139.001]]), difficulty: 0 }))
  const fresh = { ...report('fresh', [[35, 139], [35, 139.001]]), difficulty: 4, created_at: new Date().toISOString() }
  const { aggregatedReports } = aggregateReports([...stale, fresh])
  const segment = aggregatedReports.find((item: Report) => item.source_reports!.some((item) => item.id === 'fresh'))
  assert.equal(segment!.recent_average, 4)
  assert.equal(segment!.recent_count, 1)
})

test('a segment group carries the latest of its confirmations', () => {
  const withFresh = { ...report('fresh', [[35, 139], [35, 139.001]]), last_confirmed_at: '2026-11-08T00:00:00Z', confirmation_count: 1 }
  const withOld = { ...report('old', [[35, 139.0002], [35, 139.0008]]), last_confirmed_at: '2026-10-01T00:00:00Z', confirmation_count: 4 }
  const { aggregatedReports } = aggregateReports([withOld, withFresh])
  const group = aggregatedReports.find((item: Report) => item.reports_count === 2)
  assert.equal(group!.last_confirmed_at, '2026-11-08T00:00:00Z')
  // A group where nobody confirmed after posting shows no freshness line
  // rather than a fabricated date.
  const lone = aggregateReports([report('lone', [[34, 138], [34, 138.001]])]).aggregatedReports[0]
  assert.equal(lone.last_confirmed_at, null)
})
