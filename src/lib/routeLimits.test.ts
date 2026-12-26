import test from 'node:test'
import assert from 'node:assert/strict'
import { canAddRoadPoint, canAddRoutePoint, isRoadReportTooLong } from './routeLimits.ts'
import { MAX_POINT_INTERVAL_METERS, MAX_ROAD_REPORT_METERS, MAX_ROUTE_PLANNER_POINTS } from './distance.ts'
import type { LatLng } from './types.ts'

// ~1km of latitude per step, comfortably inside the spacing rule.
const step = 0.008988
const at = (index: number) => ({ lat: 35 + index * step, lng: 139 })
const fill = (count: number) => Array.from({ length: count }, (_, index) => at(index))

// Three points a browser audit placed in a row, then thinned to two by deleting
// the middle one. Measured against the real distance function: first→middle
// 589m and middle→last 645m are both legal steps, but first→last is 1060m. The
// deletion refusal this used to pin (canRemoveRoutePoint) is gone with the
// auto-repair: deleteRoutePoint (routeFill.js) bridges that 1060m join with
// fillers, and its tests pin the repair's legality there.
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

test('the audit sequence — draw three points — keeps every edit repairable', () => {
  let points: LatLng[] = []
  for (const point of bent) {
    assert.deepEqual(canAddRoutePoint(points, point), { ok: true })
    points = [...points, point]
  }
  // Deletion now repairs its own spacing (routeFill.js deleteRoutePoint), so
  // a list the planner can still build on is a list whose route can still be
  // finished — no stranded state exists to pin here any more.
  assert.deepEqual(canAddRoutePoint(points, { lat: 35.694, lng: 139.759 }), { ok: true })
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
