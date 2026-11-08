import test from 'node:test'
import assert from 'node:assert/strict'
import { canAddRoadPoint, canAddRoutePoint, canRemoveRoutePoint, isRoadReportTooLong } from './routeLimits.js'
import { MAX_POINT_INTERVAL_METERS, MAX_ROAD_REPORT_METERS, MAX_ROUTE_PLANNER_POINTS } from './distance.js'

// ~1km of latitude per step, comfortably inside the spacing rule.
const step = 0.008988
const at = (index) => ({ lat: 35 + index * step, lng: 139 })
const fill = (count) => Array.from({ length: count }, (_, index) => at(index))

// Three points a browser audit placed in a row, then thinned to two by deleting
// the middle one. Measured against the real distance function: first→middle
// 589m and middle→last 645m are both legal steps, but first→last is 1060m, so
// removing the middle point left a gap wider than the rule allows.
const bent = [{ lat: 35.68, lng: 139.76 }, { lat: 35.6847, lng: 139.763 }, { lat: 35.6895, lng: 139.759 }]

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

test('a point whose removal would leave a gap over 1km is refused, and the pair is named', () => {
  const refusal = canRemoveRoutePoint(bent, 1)
  assert.equal(refusal.ok, false)
  assert.equal(refusal.reason, 'too-long')
  assert.equal(refusal.index, 1)
  assert.ok(refusal.meters > MAX_POINT_INTERVAL_METERS)
})

test('the audit sequence — draw three points, delete the middle one — never strands the route', () => {
  let points = []
  for (const point of bent) {
    assert.deepEqual(canAddRoutePoint(points, point), { ok: true })
    points = [...points, point]
  }
  assert.equal(canRemoveRoutePoint(points, 1).ok, false)
  // The refusal left the three drawn points alone, and a list the planner can
  // still build on is a list whose route can still be finished.
  assert.deepEqual(canAddRoutePoint(points, { lat: 35.694, lng: 139.759 }), { ok: true })
  // The point the user wanted gone is still gone-able: deleting from the end
  // never joins distant neighbours, so the same edit works in another order.
  const fromEnd = [...points]
  while (fromEnd.length > 1) {
    assert.deepEqual(canRemoveRoutePoint(fromEnd, fromEnd.length - 1), { ok: true })
    fromEnd.pop()
  }
  assert.deepEqual(fromEnd, [bent[0]])
})

test('a list that already carries an over-1km gap cannot be appended to', () => {
  // A new point always lands at the end, so appending can never close a gap in
  // the middle: accepting the tap would only add a point to a broken route.
  const [first, , last] = bent
  assert.deepEqual(canAddRoutePoint([first, last], { lat: 35.694, lng: 139.759 }), { ok: false, reason: 'too-long' })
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

test('the total cap measures the stored geometry, not the waypoints behind it', () => {
  // A road that winds: 20 diagonal steps of ~664m make 13km of geometry between
  // two points that are only 7km apart. The Worker caps the geometry, so the
  // client has to as well, or the section is refused after it was confirmed.
  const winding = Array.from({ length: 21 }, (_, index) => ({ lat: 35 + (index % 2) * 0.005, lng: 139 + index * 0.004 }))
  assert.equal(isRoadReportTooLong([winding[0], winding.at(-1)]), false)
  assert.equal(isRoadReportTooLong(winding), true)
})
