import test from 'node:test'
import assert from 'node:assert/strict'
import { canAddRoadPoint, canAddRoutePoint } from './routeLimits.js'
import { MAX_ROAD_REPORT_METERS, MAX_ROUTE_PLANNER_POINTS } from './distance.js'

// ~1km of latitude per step, comfortably inside the spacing rule.
const step = 0.008988
const at = (index) => ({ lat: 35 + index * step, lng: 139 })
const fill = (count) => Array.from({ length: count }, (_, index) => at(index))

test('a route point within 1km of the previous one is accepted', () => {
  assert.deepEqual(canAddRoutePoint([at(0), at(1)], at(2)), { ok: true })
  assert.deepEqual(canAddRoutePoint([], at(0)), { ok: true })
})

test('a route point more than 1km away is refused with a reason the UI can show', () => {
  const far = { lat: 35.05, lng: 139 }
  assert.deepEqual(canAddRoutePoint([at(0), at(1)], far), { ok: false, reason: 'too-long' })
})

test('the route planner stops at its point cap so no doomed request is queued', () => {
  const full = fill(MAX_ROUTE_PLANNER_POINTS)
  assert.equal(MAX_ROUTE_PLANNER_POINTS, 50)
  assert.deepEqual(canAddRoutePoint(full, at(MAX_ROUTE_PLANNER_POINTS)), { ok: false, reason: 'too-many' })
  // The cap must not shadow the spacing rule for earlier points.
  assert.deepEqual(canAddRoutePoint(fill(MAX_ROUTE_PLANNER_POINTS - 1), at(MAX_ROUTE_PLANNER_POINTS - 1)), { ok: true })
})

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
