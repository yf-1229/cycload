import test from 'node:test'
import assert from 'node:assert/strict'
import { canAddRoadPoint, isRoadReportTooLong } from './routeLimits.js'

// ~1km of latitude per step, comfortably inside the spacing rule.
const step = 0.008988
const at = (index) => ({ lat: 35 + index * step, lng: 139 })
const fill = (count) => Array.from({ length: count }, (_, index) => at(index))

test('a road report is capped on spacing and on total length', () => {
  assert.deepEqual(canAddRoadPoint([], at(0)), { ok: true })
  assert.deepEqual(canAddRoadPoint([at(0), at(1)], at(2)), { ok: true })
  assert.deepEqual(canAddRoadPoint([at(0), at(1)], { lat: 35.05, lng: 139 }), { ok: false, reason: 'too-long' })
})

test('a road report cannot be stretched past the total length even with legal steps', () => {
  // Each step is ~999m, so the 1km spacing rule is satisfied throughout and only
  // the total cap can refuse. Measured against the real distance function:
  // 11 points is 9994m and fits, 12 points is 10994m and does not.
  const ten = fill(10)
  assert.deepEqual(canAddRoadPoint(ten, at(10)), { ok: true })
  assert.deepEqual(canAddRoadPoint(ten, at(11)), { ok: false, reason: 'too-long' })
})

test('the total cap measures the stored geometry, not the waypoints behind it', () => {
  // A road that winds: 20 diagonal steps of ~664m make 13km of geometry between
  // two points that are only 7km apart. The Worker caps the geometry, so the
  // client has to as well, or the section is refused after it was confirmed.
  const winding = Array.from({ length: 21 }, (_, index) => ({ lat: 35 + (index % 2) * 0.005, lng: 139 + index * 0.004 }))
  assert.equal(isRoadReportTooLong([winding[0], winding.at(-1)]), false)
  assert.equal(isRoadReportTooLong(winding), true)
})
