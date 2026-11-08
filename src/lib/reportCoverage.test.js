import test from 'node:test'
import assert from 'node:assert/strict'
import { COVERAGE_CELL_DEGREES, coverageOpacity, reportCoverageCells } from './reportCoverage.js'

const road = (lat, lng, extra = {}) => ({ report_type: 'road', lat, lng, ...extra })
const information = (lat, lng) => ({ report_type: 'information', lat, lng })

test('coverage cells bucket road reports into ~1.1km squares', () => {
  const cells = reportCoverageCells([
    road(35.681, 139.761),
    road(35.682, 139.762), // same 0.01° cell as the first
    road(35.691, 139.761), // adjacent cell
    information(35.685, 139.765),
  ])
  assert.equal(cells.length, 2)
  const dense = cells.find((cell) => cell.count === 2)
  const single = cells.find((cell) => cell.count === 1)
  assert.equal(dense.south, 35.68)
  assert.equal(dense.west, 139.76)
  assert.equal(dense.north, dense.south + COVERAGE_CELL_DEGREES)
  assert.ok(Math.abs(dense.east - 139.77) < 1e-9)
  assert.equal(single.south, 35.69)
})

test('coverage follows floor rules for negative and fractional coordinates', () => {
  const cells = reportCoverageCells([road(-0.005, 139.76)])
  // -0.005 floors into the cell that starts at -0.01, not the 0 cell.
  assert.equal(cells[0].south, -0.01)
  assert.equal(cells[0].north, 0)
})

test('coverage ignores broken reports instead of throwing', () => {
  assert.deepEqual(reportCoverageCells([null, { report_type: 'road', lat: 'x' }, { report_type: 'road', lat: 35.7, lng: NaN }]), [])
})

test('coverage opacity saturates at eight reports', () => {
  assert.equal(coverageOpacity(1), 0.08 + 0.22 / 8)
  assert.equal(coverageOpacity(8), 0.3)
  assert.equal(coverageOpacity(500), 0.3)
  assert.equal(coverageOpacity(0), 0.08)
})
