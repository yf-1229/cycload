import test from 'node:test'
import assert from 'node:assert/strict'
import { COVERAGE_CELL_DEGREES, coverageOpacity, reportClusterPoints, reportCoverageCells } from './reportCoverage.ts'
import type { DifficultyLevelInfo, Report } from './types.ts'

// The coverage helpers take Report[]; the fixtures omit fields on purpose (a
// malformed report must be ignored, not crash), so cast.
const road = (lat: number, lng: number, extra: Record<string, unknown> = {}) => ({ report_type: 'road', lat, lng, ...extra }) as unknown as Report
const information = (lat: number, lng: number) => ({ report_type: 'information', lat, lng }) as unknown as Report

test('coverage cells bucket road reports into ~1.1km squares', () => {
  const cells = reportCoverageCells([
    road(35.681, 139.761),
    road(35.682, 139.762), // same 0.01° cell as the first
    road(35.691, 139.761), // adjacent cell
    information(35.685, 139.765),
  ])
  assert.equal(cells.length, 2)
  const dense = cells.find((cell) => cell.count === 2)!
  const single = cells.find((cell) => cell.count === 1)!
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
  assert.deepEqual(reportCoverageCells([null, { report_type: 'road', lat: 'x' }, { report_type: 'road', lat: 35.7, lng: NaN }] as unknown as Report[]), [])
})

test('coverage opacity saturates at eight reports', () => {
  assert.equal(coverageOpacity(1), 0.08 + 0.22 / 8)
  assert.equal(coverageOpacity(8), 0.3)
  assert.equal(coverageOpacity(500), 0.3)
  assert.equal(coverageOpacity(0), 0.08)
})

test('the low-zoom summary keeps one point per cell with its worst level', () => {
  const levels = [
    { value: 0, color: '#16803c' },
    { value: 2, color: '#ea6a0a' },
    { value: 4, color: '#111111' },
  ] as unknown as DifficultyLevelInfo[]
  const points = reportClusterPoints([
    { report_type: 'road', difficulty: 0, lat: 35.6601, lng: 139.7001 },
    { report_type: 'road', difficulty: 4, lat: 35.6602, lng: 139.7002 },
    { report_type: 'road', difficulty: 2, lat: 35.6900, lng: 139.7000 },
    { report_type: 'information', lat: 35.6603, lng: 139.7003 },
  ] as unknown as Report[], levels)
  assert.equal(points.length, 2)
  const first = points.find((point) => point.count === 2)!
  assert.equal(first.difficulty, 4)
  assert.equal(first.color, '#111111')
  const second = points.find((point) => point.count === 1)!
  assert.equal(second.color, '#ea6a0a')
})
