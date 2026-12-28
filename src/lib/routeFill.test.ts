import test from 'node:test'
import assert from 'node:assert/strict'
import { appendPendingDestination, expandRoutePoints, expandedRoutePointCount, fillBetween, deleteRoutePoint, insertRoutePoint, insertTapIntoRoute, replaceRoutePoint, reverseRoutePoints, routeEndpointFromSearch, sampleRoutePoints, setRouteEndpoint, tapInsertIndex, waypointInsertIndex } from './routeFill.ts'
import { MAX_POINT_INTERVAL_METERS, MAX_ROUTE_PLANNER_POINTS, distanceMeters } from './distance.ts'
import type { AnyPoint, RoutePoint } from './types.ts'

// ~1km of latitude per step, the unit the spacing rule is written in.
const step = 0.008988
const at = (index: number, lng = 139) => ({ lat: 35 + index * step, lng })

function maxGap(points: AnyPoint[]) {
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
  assert.ok(points.added! >= 2)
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
  assert.deepEqual(sampled.points.at(-1), { lat: line.at(-1)![0], lng: line.at(-1)![1] })
  assert.ok(maxGap(sampled.points.map(({ lat, lng }: { lat: number; lng: number }) => [lat, lng] as [number, number])) <= MAX_POINT_INTERVAL_METERS)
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

test('a tap on the middle of the line inserts there instead of appending', () => {
  // ~500m steps: no filler points, so the index assertions stay exact.
  const chain = [at(0), at(0.5), at(1), at(1.5)]
  const midLine = { lat: at(1).lat + step / 4, lng: 139.0004 }
  assert.equal(tapInsertIndex(chain, midLine), 3)
  const result = insertTapIntoRoute(chain, midLine)
  assert.equal(result.ok, true)
  assert.equal(result.points.length, 5)
  // The tap sits between the pair it lays between, not at the end.
  assert.deepEqual(result.points[3], midLine)
  assert.deepEqual(result.points[0], chain[0])
  assert.deepEqual(result.points.at(-1), chain.at(-1))
})

test('a tap past the goal appends and a tap behind the start prepends', () => {
  const chain = [at(0), at(1), at(2)]
  assert.equal(tapInsertIndex(chain, at(4)), 3)
  assert.equal(tapInsertIndex(chain, at(-2)), 0)
  // The input list is never mutated.
  assert.equal(chain.length, 3)
})

test('a tap far from the line keeps the historical append behaviour', () => {
  const chain = [at(0), at(1), at(2)]
  // 2km to the side of the middle: appending costs the least there.
  assert.equal(tapInsertIndex(chain, { lat: at(1).lat, lng: 139 + 0.02 }), 3)
})

test('a mid-route tap leaves every gap inside the 1km cap after expansion', () => {
  const expanded = expandRoutePoints([at(0), at(4)])
  const tap = { lat: at(2).lat, lng: 139.003 }
  const result = insertTapIntoRoute(expanded.points, tap)
  assert.equal(result.ok, true)
  assert.ok(maxGap(result.points) <= MAX_POINT_INTERVAL_METERS, `gap ${maxGap(result.points)} exceeds the cap`)
  assert.ok(result.points.length <= MAX_ROUTE_PLANNER_POINTS)
  // The tap itself is inside the list exactly once.
  assert.equal(result.points.filter((point: RoutePoint) => point.lat === tap.lat && point.lng === tap.lng).length, 1)
  assert.ok(result.points[0].lat === expanded.points[0].lat)
  assert.ok(result.points.at(-1)!.lat === expanded.points.at(-1)!.lat)
})

test('a dropped handle bends its own stretch even when dropped far away', () => {
  const chain = [at(0), at(1), at(2), at(3)]
  // Grabbed mid-way between at(1) and at(2)...
  const near = { lat: at(1).lat + step / 2, lng: 139 }
  // ...and pulled a kilometre east, past the goal.
  const farDrop = { lat: near.lat, lng: 139.0105 }
  const result = insertTapIntoRoute(chain, farDrop, { near })
  assert.equal(result.ok, true)
  // The drop lands between at(1) and at(2), not appended after the goal, and
  // the re-expansion keeps every gap legal across the long detour.
  const position = result.points.findIndex((point: RoutePoint) => point.lat === farDrop.lat && point.lng === farDrop.lng)
  assert.ok(position > 0 && position < result.points.length - 1, `dropped at ${position} of ${result.points.length}`)
  // The immediate neighbours may be fillers the expansion added across the long
  // detour, so the stretch is judged by order, not by adjacency: the drop sits
  // between the waypoints the grab point named, and both endpoints stay put.
  const indexAt1 = result.points.findIndex((point: RoutePoint) => !point.auto && point.lat === at(1).lat)
  const indexAt2 = result.points.findIndex((point: RoutePoint) => !point.auto && point.lat === at(2).lat)
  assert.ok(position > indexAt1 && position < indexAt2, `dropped at ${position}, between ${indexAt1} and ${indexAt2}`)
  assert.deepEqual(result.points.at(-1), at(3))
  assert.ok(maxGap(result.points) <= MAX_POINT_INTERVAL_METERS)
  // Without `near` the same far drop appends (tap semantics unchanged): a
  // point dropped clearly past the goal is an extension of the trip, not a via.
  const goalSideDrop = { lat: at(5).lat, lng: 139.0105 }
  const tap = insertTapIntoRoute(chain, goalSideDrop)
  const dropIndex = tap.points.findIndex((point: RoutePoint) => point.lat === goalSideDrop.lat && point.lng === goalSideDrop.lng)
  const goalIndex = tap.points.findIndex((point: RoutePoint) => point.lat === at(3).lat && point.lng === at(3).lng)
  assert.ok(dropIndex > goalIndex && dropIndex === tap.points.length - 1, `drop at ${dropIndex} of ${tap.points.length}, goal at ${goalIndex}`)
})

test('trivial inputs to tap insertion append instead of throwing', () => {
  assert.equal(tapInsertIndex([], { lat: 35, lng: 139 }), 0)
  assert.equal(tapInsertIndex([at(0)], { lat: 35, lng: 139 }), 1)
  assert.deepEqual(insertTapIntoRoute([at(0)], null).points, [at(0)])
})

test('a tap that overflows the 50-point cap is refused with a reason', () => {
  // A complete 49-point list: one more tap before a 2km-away finish fills over the cap.
  const long = Array.from({ length: 49 }, (_, index) => at(index * 0.25))
  const far = at(60)
  const result = insertTapIntoRoute(long, far)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'too-many')
  assert.ok((result as { required: number }).required > MAX_ROUTE_PLANNER_POINTS)
})

test('a tap on an existing waypoint is a duplicate, not a second point', () => {
  // ~500m gaps: a legal list, so the inserted-count assertions stay exact.
  const chain = [at(0), at(0.5), at(1)]
  // ~20m from the middle point: the same spot at city zoom.
  const onPin = { lat: at(0.5).lat + 0.00018, lng: 139 }
  const duplicate = insertTapIntoRoute(chain, onPin)
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.reason, 'duplicate')
  assert.equal(duplicate.points.length, chain.length)
  // ~50m away is a different decision and still lands.
  const beside = { lat: at(0.5).lat + 0.00045, lng: 139 }
  const besideResult = insertTapIntoRoute(chain, beside)
  assert.equal(besideResult.ok, true)
  assert.equal(besideResult.points.length, chain.length + 1)
  // Handle drops inherit the same refusal: dropping the grab back on a pin
  // must not stack a waypoint on it.
  const near = { lat: at(0.5).lat + step / 4, lng: 139 }
  const dropOnPin = insertTapIntoRoute(chain, onPin, { near })
  assert.equal(dropOnPin.ok, false)
  assert.equal(dropOnPin.reason, 'duplicate')
})

test('reversing a route keeps every invariant and swaps the endpoints', () => {
  const expanded = expandRoutePoints([at(0), at(2), at(2, 139.02)])
  const reversed = reverseRoutePoints(expanded.points)
  assert.equal(reversed.length, expanded.points.length)
  assert.deepEqual(reversed[0], expanded.points.at(-1))
  assert.deepEqual(reversed.at(-1), expanded.points[0])
  assert.ok(maxGap(reversed) <= MAX_POINT_INTERVAL_METERS)
  // The input list is not mutated.
  assert.deepEqual(expanded.points[0], at(0))
  // Degenerate inputs append instead of throwing.
  assert.deepEqual(reverseRoutePoints([]), [])
  assert.deepEqual(reverseRoutePoints(null), [])
})

test('a waypoint dragged far away is repaired with fillers, not refused', () => {
  // Two taps ~1.1km apart with a filler between; the middle point is dragged
  // 3km east, which used to be refused with the 1km message.
  const chain = [{ lat: 35, lng: 139 }, { lat: 35, lng: 139.0033 }, { lat: 35, lng: 139.010 }]
  const dropped = { lat: 35.01, lng: 139.035 }
  const result = replaceRoutePoint(chain, 1, dropped)
  assert.equal(result.ok, true)
  // The dragged point sits where it was dropped, as the user's own waypoint.
  const position = result.points.findIndex((point: RoutePoint) => point.lat === dropped.lat && point.lng === dropped.lng)
  assert.ok(position > 0 && position < result.points.length - 1)
  assert.ok(maxGap(result.points) <= MAX_POINT_INTERVAL_METERS)
  assert.ok(result.points.length <= MAX_ROUTE_PLANNER_POINTS)
  // The endpoints did not move and the input list was not mutated.
  assert.deepEqual(result.points[0], chain[0])
  assert.deepEqual(result.points.at(-1), chain.at(-1))
  assert.deepEqual(chain[1], { lat: 35, lng: 139.0033 })
})

test('a drag of a filler drops its auto flag, a bad drop is refused', () => {
  const chain = expandRoutePoints([{ lat: 35, lng: 139 }, { lat: 35.02, lng: 139 }]).points
  const fillerIndex = chain.findIndex((point: RoutePoint) => point.auto)
  assert.ok(fillerIndex > 0)
  const moved = replaceRoutePoint(chain, fillerIndex, { lat: chain[fillerIndex].lat + 0.001, lng: 139 })
  assert.equal(moved.ok, true)
  assert.equal(moved.points[movedIndexFor(moved.points, chain[fillerIndex])]?.auto, undefined)
  function movedIndexFor(list: RoutePoint[], original: RoutePoint) { return list.findIndex((point) => Math.abs(point.lat - (original.lat + 0.001)) < 1e-9 && Math.abs(point.lng - original.lng) < 1e-9) }
  assert.equal(replaceRoutePoint(chain, -1, { lat: 35, lng: 139 }).ok, false)
  assert.equal(replaceRoutePoint(chain, 0, null).ok, false)
  assert.equal(replaceRoutePoint(chain, 0, { lat: Number.NaN, lng: 139 }).ok, false)
})

test('a drag whose fillers overflow the 50-point cap is refused, not truncated', () => {
  // 45 user points 250m apart: dragging one 3km away adds ~3 fillers but total
  // stays inside; use a longer leg to force overflow instead: full 50-point
  // legal chain, drag a midpoint far across town.
  const full = Array.from({ length: 49 }, (_, index) => at(index * 0.25))
  const result = replaceRoutePoint(full, 24, { lat: full[24].lat, lng: 139.02 })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'too-many')
  assert.ok((result as { required: number }).required > MAX_ROUTE_PLANNER_POINTS)
})

test('a legal gap is left alone by the fill, so a dense share link stays editable', () => {
  // ~1km steps sit anywhere up to the cap: a share link decoded from them is
  // legal, and re-expanding it must not pad every gap with fillers (that
  // doubled the count and refused the next edit at the 50-point cap).
  const dense = Array.from({ length: 49 }, (_, index) => at(index * 0.99))
  const result = expandRoutePoints(dense)
  assert.equal(result.ok, true)
  assert.equal(result.added, 0)
  assert.deepEqual(result.points, dense)
  assert.equal(expandedRoutePointCount(dense), dense.length)
  // An over-cap gap is still filled with safely-sized steps.
  const sparse = [at(0), at(1.5)]
  const filled = expandRoutePoints(sparse)
  assert.ok(filled.added! >= 1)
  assert.ok(maxGap(filled.points) <= MAX_POINT_INTERVAL_METERS)
  assert.equal(expandedRoutePointCount(sparse), filled.points.length)
})

test('deleting a point bridges the gap with fillers instead of refusing', () => {
  // Three taps ~1.2km apart: the middle point used to be refused with the 1km
  // message; the repair keeps the route edited to the user's intent.
  const chain = [at(0), at(1.35), at(2.7)]
  const result = deleteRoutePoint(chain, 1)
  assert.equal(result.ok, true)
  assert.ok(result.points.length >= 3, 'the join over 1km needs fillers')
  assert.ok(maxGap(result.points) <= MAX_POINT_INTERVAL_METERS)
  assert.deepEqual(result.points[0], chain[0])
  assert.deepEqual(result.points.at(-1), chain.at(-1))
  // A close pair needs no fillers: the delete is a pure splice.
  const tight = [at(0), at(0.5), at(1)]
  const spliced = deleteRoutePoint(tight, 0)
  assert.equal(spliced.ok, true)
  assert.deepEqual(spliced.points, [at(0.5), at(1)])
  // The input list is not mutated.
  assert.equal(chain.length, 3)
})

test('deleting from the end never needs repair, and a bad index is refused', () => {
  const chain = [at(0), at(0.5), at(1)]
  const result = deleteRoutePoint(chain, chain.length - 1)
  assert.equal(result.ok, true)
  assert.deepEqual(result.points, [at(0), at(0.5)])
  assert.equal(deleteRoutePoint(chain, -1).ok, false)
  assert.equal(deleteRoutePoint(chain, 3).ok, false)
  assert.deepEqual(deleteRoutePoint([], 0).points, [])
})

test('a delete whose repair would overflow the 50-point cap is refused', () => {
  // A cap-full chain of ~1km steps: deleting the middle joins a 2km pair,
  // and the two fillers that bridge it would land one over the cap.
  const full = Array.from({ length: 50 }, (_, index) => at(index))
  const result = deleteRoutePoint(full, 25)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'too-many')
  assert.equal(result.points.length, full.length)
})

// A place-search result sets the route's start or destination (#64): the same
// invariants as a tap apply — auto fillers re-expand any gap over 1km, a point
// within 30m of another waypoint is a duplicate, and a fill that would overflow
// the 50-point cap refuses the set and leaves the list untouched.

test('setting a start on an empty route adds it in front', () => {
  const result = setRouteEndpoint([], 'start', at(0))
  assert.equal(result.ok, true)
  assert.equal(result.changed, 'added')
  assert.deepEqual(result.points, [at(0)])
})

test('replacing the start keeps the via points and the destination in place', () => {
  // ~500m gaps: a legal list, so the position assertions stay exact.
  const via = at(0.5, 139.001)
  const chain = [at(0), via, at(1)]
  const newStart = { lat: 35.001, lng: 139.002 }
  const result = setRouteEndpoint(chain, 'start', newStart)
  assert.equal(result.ok, true)
  assert.equal(result.changed, 'replaced')
  assert.deepEqual(result.points, [newStart, via, at(1)])
  // The input list is not mutated.
  assert.deepEqual(chain[0], at(0))
})

test('setting an end with only a start appends the destination', () => {
  const result = setRouteEndpoint([at(0)], 'end', at(0.5))
  assert.equal(result.ok, true)
  assert.equal(result.changed, 'added')
  assert.deepEqual(result.points, [at(0), at(0.5)])
})

test('replacing the end keeps the start and the via points in place', () => {
  const via = at(0.5, 139.001)
  const chain = [at(0), via, at(1)]
  // ~90m east of the old destination: a different spot, and still inside the
  // 1km cap from the via, so no fillers are needed.
  const newEnd = { lat: at(1).lat, lng: 139.001 }
  const result = setRouteEndpoint(chain, 'end', newEnd)
  assert.equal(result.ok, true)
  assert.equal(result.changed, 'replaced')
  assert.deepEqual(result.points, [at(0), via, newEnd])
})

test('an end without any start is refused and the list is left untouched', () => {
  const empty = setRouteEndpoint([], 'end', at(0))
  assert.equal(empty.ok, false)
  assert.equal(empty.reason, 'no-start')
  assert.deepEqual(empty.points, [])
  // Auto fillers alone are not a start either: only a user-chosen point is.
  const fillersOnly = [{ lat: at(0.5).lat, lng: 139, auto: true }]
  const fillerResult = setRouteEndpoint(fillersOnly, 'end', at(1))
  assert.equal(fillerResult.ok, false)
  assert.equal(fillerResult.reason, 'no-start')
  assert.deepEqual(fillerResult.points, fillersOnly)
})

test('an endpoint within 30m of another waypoint is a duplicate, not a new endpoint', () => {
  const chain = [at(0), at(0.5), at(1)]
  // ~20m from the via: replacing the start must not stack on it.
  const onVia = { lat: at(0.5).lat + 0.00018, lng: 139 }
  const startDup = setRouteEndpoint(chain, 'start', onVia)
  assert.equal(startDup.ok, false)
  assert.equal(startDup.reason, 'duplicate')
  assert.deepEqual(startDup.points, chain)
  // The endpoint being replaced is excluded from the check, but every other
  // waypoint still counts: an end near the start is a duplicate too.
  const endDup = setRouteEndpoint(chain, 'end', { lat: at(0).lat + 0.00018, lng: 139 })
  assert.equal(endDup.ok, false)
  assert.equal(endDup.reason, 'duplicate')
  assert.deepEqual(endDup.points, chain)
})

test('an endpoint whose fillers overflow the 50-point cap is refused with the list untouched', () => {
  // A 49-point chain of ~250m steps; replacing the last point with one ~48km
  // away needs more fillers than the cap allows.
  const long = Array.from({ length: 49 }, (_, index) => at(index * 0.25))
  const result = setRouteEndpoint(long, 'end', at(60))
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'too-many')
  assert.ok((result as { required: number }).required > MAX_ROUTE_PLANNER_POINTS)
  assert.deepEqual(result.points, long)
})

test('setting an endpoint re-expands the list so a gap over 1km is filled', () => {
  // Only a start chosen: the destination 3km away is appended, and the fillers
  // bridge the gap the same way a far tap's would.
  const result = setRouteEndpoint([at(0)], 'end', at(3))
  assert.equal(result.ok, true)
  assert.equal(result.changed, 'added')
  assert.ok(result.added! >= 2)
  assert.deepEqual(result.points[0], at(0))
  assert.deepEqual(result.points.at(-1), at(3))
  assert.ok(maxGap(result.points) <= MAX_POINT_INTERVAL_METERS, `gap ${maxGap(result.points)} exceeds the cap`)
  assert.ok(result.points.length <= MAX_ROUTE_PLANNER_POINTS)
})

// routeEndpointFromSearch (#77): the search sheet's "route from/to here" handoff
// is setRouteEndpoint plus a notice classification, with the place name carried
// along for the caller's notice (RoutePoint itself has no name field).

test('a search result set as start on an empty route is added and carries its name', () => {
  const result = routeEndpointFromSearch([], 'start', { ...at(0), name: '渋谷駅' })
  assert.equal(result.ok, true)
  assert.equal(result.notice, 'set')
  assert.equal(result.changed, 'added')
  assert.deepEqual(result.points, [at(0)])
  assert.equal(result.name, '渋谷駅')
})

test('a search result set as end without a start is classified no-start', () => {
  const result = routeEndpointFromSearch([], 'end', { ...at(0), name: '○○公園' })
  assert.equal(result.ok, false)
  assert.equal(result.notice, 'no-start')
  assert.deepEqual(result.points, [])
  assert.equal(result.name, '○○公園')
})

test('a search result within 30m of an existing waypoint is a duplicate refusal', () => {
  const chain = [at(0), at(1)]
  // ~20m from the start: an end may not stack on another waypoint.
  const result = routeEndpointFromSearch(chain, 'end', { lat: at(0).lat + 0.00018, lng: 139, name: '近すぎる地点' })
  assert.equal(result.ok, false)
  assert.equal(result.notice, 'duplicate')
  assert.deepEqual(result.points, chain)
})

// appendPendingDestination (#77): a destination picked from the search sheet
// before any start existed is appended once a start is in the list, through the
// same setRouteEndpoint rules as every other endpoint.

test('a pending destination is appended after the start is set', () => {
  const { points, appended } = appendPendingDestination([at(0)], { ...at(0.5), name: '○○公園' })
  assert.equal(appended?.ok, true)
  assert.equal(appended?.notice, 'set')
  assert.equal(appended?.name, '○○公園')
  assert.deepEqual(points, [at(0), at(0.5)])
})

test('a pending destination 3km from the start is appended with fillers bridging the gap', () => {
  const { points, appended } = appendPendingDestination([at(0)], { ...at(3), name: '遠い目的地' })
  assert.equal(appended?.ok, true)
  assert.deepEqual(points[0], at(0))
  assert.deepEqual(points.at(-1), at(3))
  assert.ok(maxGap(points) <= MAX_POINT_INTERVAL_METERS, `gap ${maxGap(points)} exceeds the cap`)
  assert.ok(points.length <= MAX_ROUTE_PLANNER_POINTS)
})

test('a pending destination within 30m of the start is refused and the list is untouched', () => {
  const start = [at(0)]
  const { points, appended } = appendPendingDestination(start, { lat: at(0).lat + 0.00018, lng: 139, name: 'ほぼ同じ場所' })
  assert.equal(appended?.ok, false)
  assert.equal(appended?.notice, 'duplicate')
  // The refusal leaves the start list as it was, so the caller keeps the
  // pending destination and the rider can pick the start again.
  assert.deepEqual(points, start)
})

test('a pending destination whose fillers overflow the 50-point cap is refused', () => {
  const start = [at(0)]
  const { points, appended } = appendPendingDestination(start, { ...at(60), name: 'はるか先' })
  assert.equal(appended?.ok, false)
  assert.equal(appended?.notice, 'too-many')
  assert.ok((appended as { required: number }).required > MAX_ROUTE_PLANNER_POINTS)
  assert.deepEqual(points, start)
})

test('no pending destination leaves the list unchanged', () => {
  const chain = [at(0), at(0.5)]
  const { points, appended } = appendPendingDestination(chain, null)
  assert.equal(appended, null)
  assert.deepEqual(points, chain)
})
