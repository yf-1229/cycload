import test from 'node:test'
import assert from 'node:assert/strict'
import { expandBounds, padBounds } from './mapBounds.js'

test('padding grows each side by a fraction of the span', () => {
  assert.deepEqual(padBounds({ south: 0, west: 0, north: 10, east: 20 }), { south: -1, west: -2, north: 11, east: 22 })
})

test('doubling keeps the centre and doubles both spans', () => {
  const bounds = { south: 35, west: 139, north: 36, east: 141 }
  assert.deepEqual(expandBounds(bounds), { south: 34.5, west: 138, north: 36.5, east: 142 })
})

test('a custom factor scales each axis from the centre', () => {
  const bounds = { south: 0, west: 0, north: 2, east: 4 }
  assert.deepEqual(expandBounds(bounds, 3), { south: -2, west: -4, north: 4, east: 8 })
})

test('growth stops at the renderable latitude and the antimeridian', () => {
  const bounds = { south: -84, west: -179, north: 84, east: 179 }
  assert.deepEqual(expandBounds(bounds, 10), { south: -85, west: -180, north: 85, east: 180 })
})
