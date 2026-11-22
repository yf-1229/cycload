import test from 'node:test'
import assert from 'node:assert/strict'
import { expandRoutePoints, expandedRoutePointCount, fillBetween, insertRoutePoint, sampleRoutePoints, waypointInsertIndex } from './routeFill.js'
import { MAX_POINT_INTERVAL_METERS, MAX_ROUTE_PLANNER_POINTS, distanceMeters } from './distance.js'

// ~1km of latitude per step, the unit the spacing rule is written in.
const step = 0.008988
const at = (index, lng = 139) => ({ lat: 35 + index * step, lng })

function maxGap(points) {
  let worst = 0
  for (let index = 1; index < points.length; index += 1) {
    worst = Math.max(worst, distanceMeters(points[index - 1], points[index]))
  }
  return worst
}

test('a tap 3km away is filled with waypoints instead of being refused', () => {
  const points = expandRoutePoints([at(0), at(3)])
  assert.equal(points.ok, true)
  // 3km at <=1km per step needs at least 3 segments, so at least 2 filler points.
  assert.ok(points.points.length >= 4)
  assert.ok(points.added >= 2)
  assert.ok(maxGap(points.points) <= MAX_POINT_INTERVAL_METERS, `gap ${maxGap(points.points)} exceeds the cap`)
  assert.deepEqual(points.points[0], at(0))
  assert.deepEqual(points.points.at(-1), at(3))
})

test('a tap already within 1km is untouched', () => {
  const short = [{ lat: 35, lng: 139 }, { lat: 35.004, lng: 139.002 }]
  const result = expandRoutePoints(short)
  assert.equal(result.added, 0)
  assert.deepEqual(result.points, short)
  assert.deepEqual(fillBetween(short[0], short[1]), [])
})

test('a route too long to express in 50 points is refused, not silently truncated', () => {
  // 60km of latitude: 60 segments at 1km cannot fit a 50-point list.
  const far = [{ lat: 35, lng: 139 }, { lat: 35.54, lng: 139 }]
  const result = expandRoutePoints(far)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'too-many')
  assert.deepEqual(result.points, far)
  assert.ok(expandedRoutePointCount(far) > MAX_ROUTE_PLANNER_POINTS)
})

test('the count of a chain matches the list expandRoutePoints builds', () => {
  const chain = [at(0), at(2), at(2, 139.02), at(4, 139.02)]
  assert.equal(expandedRoutePointCount(chain), expandRoutePoints(chain).points.length)
})

test('fine taps survive a round trip through the fill unchanged', () => {
  // ~440m apart: comfortably inside the cap, so nothing may be inserted.
  const fine = Array.from({ length: 6 }, (_, index) => ({ lat: 35 + index * 0.004, lng: 139 + index * 0.0004 }))
  const result = expandRoutePoints(fine)
  assert.equal(result.added, 0)
  assert.deepEqual(result.points, fine)
})

test('sampling a snapped line yields legal waypoints that keep both ends', () => {
  // A staircase that is far longer than 1km end to end.
  const line = []
  for (let index = 0; index <= 6; index += 1) line.push([35 + index * 0.004, 139 + index * 0.004])
  const sampled = sampleRoutePoints(line)
  assert.equal(sampled.ok, true)
  assert.deepEqual(sampled.points[0], { lat: 35, lng: 139 })
  assert.deepEqual(sampled.points.at(-1), { lat: line.at(-1)[0], lng: line.at(-1)[1] })
  assert.ok(maxGap(sampled.points.map(({ lat, lng }) => [lat, lng])) <= MAX_POINT_INTERVAL_METERS)
  assert.ok(sampled.points.length <= MAX_ROUTE_PLANNER_POINTS)
})

test('sampling refuses a line too long for the point cap instead of overfilling', () => {
  const long = [[35, 139], [35.6, 139]]
  const sampled = sampleRoutePoints(long)
  assert.equal(sampled.ok, false)
  assert.equal(sampled.reason, 'too-many')
})

test('sampling a degenerate line reports it rather than inventing a route', () => {
  assert.equal(sampleRoutePoints([]).ok, false)
  assert.equal(sampleRoutePoints([[35, 139], [35, 139]]).ok, false)
  assert.equal(sampleRoutePoints([[35, 139], [Number.NaN, 139]]).ok, false)
})

test('a detour suggestion is inserted on the stretch it belongs to, not appended', () => {
  const chain = [at(0), at(1), at(2), at(3)]
  const nearSecond = { lat: at(1).lat + 0.0008, lng: 139.001 }
  assert.equal(waypointInsertIndex(chain, nearSecond), 2)
  const inserted = insertRoutePoint(chain, nearSecond)
  assert.equal(inserted.length, 5)
  assert.deepEqual(inserted[2], nearSecond)
  assert.deepEqual(inserted[0], chain[0])
  assert.deepEqual(inserted.at(-1), chain.at(-1))
  // The input list is not mutated: it may still be React state.
  assert.equal(chain.length, 4)
})

// The planner treats the first two points as start and destination. Anything
// placed after that has to be a via point: appending made the last tap the new
// goal, so adding a point to steer the middle of the line silently moved the
// destination.
test('a point placed after the destination is inserted as a via point', () => {
  const start = at(0)
  const goal = at(2)
  const placed = insertRoutePoint([start, goal], { lat: 35.011, lng: 139.02 })
  assert.equal(placed.length, 3)
  assert.deepEqual(placed[0], start)
  assert.deepEqual(placed.at(-1), goal)
})

test('the destination never moves, wherever the next tap lands', () => {
  const start = at(0)
  const goal = at(4)
  const taps = [{ lat: 35.005, lng: 139.2 }, { lat: 35.03, lng: 138.9 }, { lat: 35.2, lng: 139 }]
  let points = [start, goal]
  for (const tap of taps) {
    points = insertRoutePoint(points, tap)
    assert.deepEqual(points.at(-1), goal)
  }
  assert.equal(points.length, 5)
})

test('inserting into an empty or single-point list still works', () => {
  assert.deepEqual(insertRoutePoint([], { lat: 35, lng: 139 }), [{ lat: 35, lng: 139 }])
  assert.equal(insertRoutePoint([at(0)], { lat: 35, lng: 139 }).length, 2)
  assert.deepEqual(insertRoutePoint([at(0), at(1)], null), [at(0), at(1)])
})
