import test from 'node:test'
import assert from 'node:assert/strict'
import { getRoadPoints } from './roadGeometry.js'

test('stored geometry points are used when every coordinate is real', () => {
  assert.deepEqual(getRoadPoints({ road_geometry: { points: [[35.1, 139.1], [35.2, 139.2]] } }), [[35.1, 139.1], [35.2, 139.2]])
})

test('clean geometry is returned without copying, because MapView re-reads it every render', () => {
  const points = [[35.1, 139.1], [35.2, 139.2]]
  assert.equal(getRoadPoints({ road_geometry: { points } }), points)
})

test('coordinates stored as strings are still converted to numbers', () => {
  assert.deepEqual(getRoadPoints({ road_geometry: { points: [['35.1', '139.1'], ['35.2', '139.2']] } }), [[35.1, 139.1], [35.2, 139.2]])
})

test('unusable coordinates are dropped instead of reaching the map', () => {
  const points = getRoadPoints({ road_geometry: { points: [[35.1, 139.1], [NaN, 139.2], [null, 139.3], [35.4, 139.4]] } })
  assert.deepEqual(points, [[35.1, 139.1], [35.4, 139.4]])
  for (const [lat, lng] of points) {
    assert.equal(Number.isFinite(lat), true)
    assert.equal(Number.isFinite(lng), true)
  }
})

test('a report without any usable coordinate yields no points rather than NaN', () => {
  assert.deepEqual(getRoadPoints({ road_geometry: { points: [[NaN, NaN], [NaN, NaN]] } }), [])
  assert.deepEqual(getRoadPoints({}), [])
})

test('start and end coordinates are the fallback and are validated too', () => {
  assert.deepEqual(getRoadPoints({ start_lat: 35.1, start_lng: 139.1, end_lat: 35.2, end_lng: 139.2 }), [[35.1, 139.1], [35.2, 139.2]])
  assert.deepEqual(getRoadPoints({ start_lat: 'x', start_lng: 139.1 }), [])
})
