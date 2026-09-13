import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregateReports, roadsOverlap } from './reportAggregation.js'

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
