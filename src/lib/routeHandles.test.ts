import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_ROUTE_HANDLES, ROUTE_HANDLE_SPACING_METERS, routeHandlePositions } from './routeHandles.ts'
import { distanceMeters, pathDistanceMeters } from './distance.ts'

const step = 0.008988
const at = (index: number, lng = 139) => ({ lat: 35 + index * step, lng })
// A north-south line from the origin to `endIndex` steps away (~1km per step).
const line = (endIndex: number): [number, number][] => [[35, 139], [35 + endIndex * step, 139]]

test('handles spread along a straight line and stay off both endpoints', () => {
  // 11 km: one grab point per 900m would need 12, capped at MAX_ROUTE_HANDLES.
  const straight = line(11.2)
  const handles = routeHandlePositions(straight)
  assert.equal(handles.length, MAX_ROUTE_HANDLES)
  const endToEnd = pathDistanceMeters(straight)
  for (const handle of handles) {
    // Inset from the endpoints by half a step, so no handle hides a waypoint pin.
    assert.ok(distanceMeters(handle, { lat: straight[0][0], lng: straight[0][1] }) < endToEnd)
    assert.ok(distanceMeters(handle, { lat: straight.at(-1)![0], lng: straight.at(-1)![1] }) < endToEnd)
  }
  // The first handle is inside the first interval, not at the line's start.
  assert.ok(distanceMeters(handles[0], { lat: straight[0][0], lng: straight[0][1] }) > ROUTE_HANDLE_SPACING_METERS / 2 - 60)
})

test('a short line still gets one handle at its middle', () => {
  const short = line(0.5)
  const handles = routeHandlePositions(short)
  assert.equal(handles.length, 1)
  const middle = { lat: (short[0][0] + short[1][0]) / 2, lng: 139 }
  assert.ok(distanceMeters(handles[0], middle) < 10)
})

test('handles follow a bent line, not the straight-line distance', () => {
  // An L: out 2km east, then 2km north. Handles must sit on the legs.
  const line: [number, number][] = [[35, 139], [35, 139 + 0.0233], [35 + 0.018, 139 + 0.0233]]
  const handles = routeHandlePositions(line)
  assert.ok(handles.length >= 1)
  for (const handle of handles) {
    const nearLeg =
      Math.abs(handle.lng - (139 + 0.0233)) < 0.0001 ||
      Math.abs(handle.lat - handle.lat) < 0.0001 && Math.abs(handle.lat - 35) < 0.0001
    assert.ok(nearLeg, `handle at ${handle.lat},${handle.lng} left the L`)
  }
})

test('degenerate lines produce nothing instead of NaN positions', () => {
  assert.deepEqual(routeHandlePositions([]), [])
  assert.deepEqual(routeHandlePositions([[35, 139]]), [])
  assert.deepEqual(routeHandlePositions([[35, 139], [35, 139]]), [])
  assert.deepEqual(routeHandlePositions(null as never), [])
  // Many-point geometry with mixed shapes (planner objects) also works.
  const mixed = [at(0), [35 + step, 139] as [number, number], at(2)]
  assert.equal(routeHandlePositions(mixed).length >= 1, true)
})
