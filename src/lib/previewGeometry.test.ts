import test from 'node:test'
import assert from 'node:assert/strict'
import { formatCoordPair, previewShape, previewViewPoint, validLatLngs } from './previewGeometry.ts'

test('validLatLngs keeps finite in-range pairs and drops the rest', () => {
  assert.deepEqual(validLatLngs([
    [35.68, 139.76],
    { lat: 35.7, lng: 139.8 },
    { lat: 'nope', lng: 139.7 },
    { lat: 95, lng: 139.7 },
    null,
  ]), [{ lat: 35.68, lng: 139.76 }, { lat: 35.7, lng: 139.8 }])
})

test('an empty or single-point selection still yields a shape', () => {
  assert.deepEqual(previewShape([]), { points: [], start: null, end: null })
  const single = previewShape([[35.68, 139.76]])
  assert.deepEqual(single.points, [{ x: 0.5, y: 0.5 }])
  assert.deepEqual(single.start, { x: 0.5, y: 0.5 })
  assert.deepEqual(single.end, { x: 0.5, y: 0.5 })
})

test('a north-south line fills the height and stays centred horizontally, north up', () => {
  const shape = previewShape([[35.0, 139.0], [35.1, 139.0]])
  assert.equal(shape.points.length, 2)
  // Same longitude: x is the centred 0.5; the northern point gets the larger y.
  assert.equal(shape.points[0].x, 0.5)
  assert.equal(shape.points[1].x, 0.5)
  assert.equal(shape.points[0].y, 0)
  assert.equal(shape.points[1].y, 1)
  assert.deepEqual(shape.start, shape.points[0])
  assert.deepEqual(shape.end, shape.points[1])
})

test('the scale is uniform: a wider-than-tall shape is centred, not stretched', () => {
  // ~0.2deg east-west, ~0.1deg north-south: the line must span the full width
  // and half the height, vertically centred.
  const shape = previewShape([[35.0, 139.0], [35.1, 139.2]])
  assert.ok(Math.abs(shape.points[0].x - 0) < 1e-9)
  assert.ok(Math.abs(shape.points[1].x - 1) < 1e-9)
  assert.ok(Math.abs(shape.points[0].y - 0.25) < 1e-9)
  assert.ok(Math.abs(shape.points[1].y - 0.75) < 1e-9)
})

test('a degenerate span (two identical points) does not divide by zero', () => {
  const shape = previewShape([[35.0, 139.0], [35.0, 139.0]])
  assert.equal(shape.points.length, 2)
  for (const point of shape.points) {
    assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y))
  }
})

test('previewViewPoint flips y so north renders at the top of the viewBox', () => {
  const top = previewViewPoint({ x: 0.5, y: 1 }, 96, 56, 8)
  const bottom = previewViewPoint({ x: 0.5, y: 0 }, 96, 56, 8)
  assert.equal(top.y, 8)
  assert.equal(bottom.y, 48)
  assert.equal(top.x, 48)
})

test('previewViewPoint scales uniformly in a wide viewBox, keeping the aspect ratio', () => {
  // 96x56 is wider than tall: the unit square must be scaled by the shorter
  // axis (height) and centred horizontally, so one unit of x and one unit of
  // y cover the same number of viewBox units — no sideways skew.
  const origin = previewViewPoint({ x: 0, y: 0 }, 96, 56, 8)
  const corner = previewViewPoint({ x: 1, y: 1 }, 96, 56, 8)
  const dx = Math.abs(corner.x - origin.x)
  const dy = Math.abs(corner.y - origin.y)
  assert.ok(Math.abs(dx - dy) < 1e-9, `dx=${dx} dy=${dy} must be equal`)
  // The scale is min(96, 56) - 2*8 = 40, not the full width 80.
  assert.ok(Math.abs(dx - 40) < 1e-9)
  // Centred: the used band starts at (96-40)/2 = 28 in x and (56-40)/2 = 8 in y.
  assert.ok(Math.abs(origin.x - 28) < 1e-9)
  assert.ok(Math.abs(corner.y - 8) < 1e-9)
  assert.ok(Math.abs(origin.y - 48) < 1e-9)
})

test('coordinates render with four decimals', () => {
  assert.equal(formatCoordPair(35.658034, 139.701636), '35.6580, 139.7016')
  assert.equal(formatCoordPair(-35.5, 139), '-35.5000, 139.0000')
})
