import test from 'node:test'
import assert from 'node:assert/strict'
import { routeReportBounds } from './routeReports.js'

test('report bounds cover every candidate with its safety margin', () => {
  const bounds = routeReportBounds([
    { points: [[35, 139], [35.01, 139.01]] },
    { points: [[34.99, 138.99], [35.02, 139.02]] },
  ])
  assert.ok(bounds.south < 34.99 && bounds.west < 138.99)
  assert.ok(bounds.north > 35.02 && bounds.east > 139.02)
})
