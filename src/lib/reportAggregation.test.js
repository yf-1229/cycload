import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregateReports, roadsOverlap, roadCells } from './reportAggregation.js'

function report(id, points) {
  const [start, end] = [points[0], points.at(-1)]
  return { id, report_type: 'road', difficulty: 2, created_at: '2026-09-01T00:00:00Z', start_lat: start[0], start_lng: start[1], end_lat: end[0], end_lng: end[1], road_geometry: points }
}

test('overlapping road geometry groups nearby selections but not crossings', () => {
  const full = report('full', [[35, 139], [35, 139.001]])
  const middle = report('middle', [[35, 139.0002], [35, 139.0008]])
  const crossing = report('crossing', [[34.9995, 139.0005], [35.0005, 139.0005]])
  assert.equal(roadsOverlap(full, middle), true)
  assert.equal(roadsOverlap(full, crossing), false)
  const { aggregatedReports } = aggregateReports([full, middle, crossing])
  assert.equal(aggregatedReports.length, 2)
  assert.equal(aggregatedReports.find((item) => item.reports_count === 2)?.source_reports.length, 2)
})

test('road cells are memoized per report so repeated comparisons stay cheap', () => {
  const one = report('one', [[35, 139], [35, 139.001]])
  assert.equal(roadCells(one), roadCells(one))
  assert.equal(roadsOverlap(one, one), true)
})

test('an aggregated segment reports the best supported confirmation count, not one contributor', () => {
  const lonely = { ...report('lonely', [[35, 139], [35, 139.001]]), confirmation_count: 0 }
  const verified = { ...report('verified', [[35, 139.0002], [35, 139.0008]]), confirmation_count: 3 }
  const { aggregatedReports } = aggregateReports([lonely, verified])
  const merged = aggregatedReports.find((item) => item.reports_count === 2)
  assert.equal(merged.source_reports.length, 2)
  assert.equal(merged.confirmation_count, 3)
})

test('a fresh extreme report is not averaged away, and the recent average is kept for display', () => {
  const stale = Array.from({ length: 4 }, (_, index) => ({ ...report(`stale${index}`, [[35 + index * .002, 139], [35 + index * .002 + .001, 139.001]]), difficulty: 0 }))
  const fresh = { ...report('fresh', [[35, 139], [35, 139.001]]), difficulty: 4, created_at: new Date().toISOString() }
  const { aggregatedReports } = aggregateReports([...stale, fresh])
  const segment = aggregatedReports.find((item) => item.source_reports.some((item) => item.id === 'fresh'))
  assert.equal(segment.recent_average, 4)
  assert.equal(segment.recent_count, 1)
})
