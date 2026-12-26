import test from 'node:test'
import assert from 'node:assert/strict'
import { bearingDegrees, routeDirectionMarks, MAX_ROUTE_ARROWS, ROUTE_ARROW_SPACING_METERS } from './routeDirection.ts'
import { distanceMeters, pathDistanceMeters } from './distance.ts'

const line = (n: number, stepDeg = 0.002) =>
  Array.from({ length: n }, (_, i) => ({ lat: 35.68 + i * stepDeg, lng: 139.76 }))

test('bearingDegrees points along the segment, not at its endpoints', () => {
  // North is 0, east is 90, south is 180. A reversed line flips by 180.
  assert.equal(Math.round(bearingDegrees({ lat: 35, lng: 139 }, { lat: 36, lng: 139 })), 0)
  assert.equal(Math.round(bearingDegrees({ lat: 35, lng: 139 }, { lat: 35, lng: 139.1 })), 90)
  assert.equal(Math.round(bearingDegrees({ lat: 36, lng: 139 }, { lat: 35, lng: 139 })), 180)
  const forward = bearingDegrees({ lat: 35, lng: 139 }, { lat: 35.05, lng: 139.05 })
  const back = bearingDegrees({ lat: 35.05, lng: 139.05 }, { lat: 35, lng: 139 })
  assert.ok(Math.abs(((forward + 180) % 360) - back) < 1, 'reversing the line must reverse the bearing')
})

test('a route shorter than one spacing still gets one mark, at its midpoint', () => {
  const short = [{ lat: 35.68, lng: 139.76 }, { lat: 35.681, lng: 139.76 }]
  const marks = routeDirectionMarks(short)
  assert.equal(marks.length, 1)
  // ~111m, so the single mark sits ~55m along and stays clear of both discs.
  assert.ok(marks[0].lat > 35.6804 && marks[0].lat < 35.6806, `midpoint was ${marks[0].lat}`)
})

test('marks never sit under the endpoint discs', () => {
  const marks = routeDirectionMarks(line(2), { spacing: 100 })
  assert.ok(marks.length >= 2)
  const total = 0.002 * 111_000 // ~222m
  for (const mark of marks) {
    const fromStart = (mark.lat - 35.68) * 111_000
    assert.ok(fromStart > total * 0.2, `mark ${fromStart}m from start is too close to the start disc`)
    assert.ok(fromStart < total * 0.8, `mark ${fromStart}m from start is too close to the destination disc`)
  }
})

test('spacing is even and the count is capped on a long route', () => {
  const path = line(20, 0.005) // ~10.6km
  const total = pathDistanceMeters(path)
  const marks = routeDirectionMarks(path, { spacing: 100 })
  assert.ok(marks.length <= MAX_ROUTE_ARROWS)
  const along = marks.map((mark) => distanceMeters(path[0], mark))
  const gaps = along.slice(1).map((value, i) => value - along[i])
  const expected = total / marks.length
  for (const gap of gaps) {
    assert.ok(Math.abs(gap - expected) < 1, `uneven spacing: ${gaps.map((g) => g.toFixed(1)).join(', ')} (expected ${expected.toFixed(1)})`)
  }
  // The run must stay inside the line: no mark pinned on top of an endpoint.
  assert.ok(along[0] > expected * 0.3, 'first mark sits too close to the start')
  assert.ok(total - along.at(-1)! > expected * 0.3, 'last mark sits too close to the destination')
})

test('the bearing follows the segment each mark actually sits on', () => {
  // Up the west side, then east: the marks on each leg must differ by ~90deg.
  const corner = [
    { lat: 35.68, lng: 139.76 },
    { lat: 35.69, lng: 139.76 },
    { lat: 35.69, lng: 139.78 },
  ]
  const marks = routeDirectionMarks(corner, { spacing: 400 })
  const bearings = marks.map((mark) => mark.bearing as number)
  assert.ok(bearings.some((b) => b < 10 || b > 350), `expected a northbound mark, got ${bearings}`)
  assert.ok(bearings.some((b) => Math.abs(b - 90) < 10), `expected an eastbound mark, got ${bearings}`)
})

test('a degenerate path yields no marks instead of throwing', () => {
  assert.deepEqual(routeDirectionMarks([]), [])
  assert.deepEqual(routeDirectionMarks([{ lat: 35.68, lng: 139.76 }]), [])
  // Repeated identical points have no length, so there is no direction to show.
  assert.deepEqual(routeDirectionMarks([{ lat: 35.68, lng: 139.76 }, { lat: 35.68, lng: 139.76 }]), [])
  assert.equal(ROUTE_ARROW_SPACING_METERS, 320)
})

test('accepts the [lat, lng] arrays the map actually passes', () => {
  // App.jsx hands MapView `[lat, lng]` pairs, not waypoint objects. Reading
  // `.lat` off an array yields NaN, and the map engine rejects a NaN position,
  // so this shape is the one that matters in production.
  const arrays: [number, number][] = [[35.68, 139.76], [35.69, 139.76], [35.69, 139.78]]
  const marks = routeDirectionMarks(arrays, { spacing: 400 })
  assert.ok(marks.length >= 2)
  for (const mark of marks) {
    assert.ok(Number.isFinite(mark.lat) && Number.isFinite(mark.lng), `non-finite mark: ${JSON.stringify(mark)}`)
    assert.ok(mark.lat >= 35.68 && mark.lat <= 35.69)
    assert.ok(mark.lng >= 139.76 && mark.lng <= 139.78)
  }
  const objects = arrays.map(([lat, lng]) => ({ lat, lng }))
  assert.deepEqual(routeDirectionMarks(arrays, { spacing: 400 }), routeDirectionMarks(objects, { spacing: 400 }))
})
