import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchBicycleRoute } from './bicycleRouting.js'

test('fetchBicycleRoute rejects segments longer than 1km before routing', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('{}') })
  await assert.rejects(
    fetchBicycleRoute([{ lat: 35, lng: 135 }, { lat: 35.01, lng: 135 }]),
    RangeError,
  )
  assert.equal(calls, 0)
})

test('a sparse router reply falls back to the straight line instead of blaming the user', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    routes: [{ geometry: { coordinates: [[135, 35], [135, 35.02]] } }],
  }))
  // The drawn points are only ~111m apart, so only the router output is sparse.
  const route = await fetchBicycleRoute([{ lat: 35, lng: 135 }, { lat: 35.001, lng: 135 }])
  assert.equal(route, null)
})

test('a very long router reply is sampled down rather than rejected', async (t) => {
  // ~990m apart: legal spacing, but 600 of them reduce to 600 points, over the cap.
  const coordinates = Array.from({ length: 600 }, (_, index) => [135, 35 + index * 0.0089])
  t.mock.method(globalThis, 'fetch', async () => Response.json({ routes: [{ geometry: { coordinates } }] }))
  const route = await fetchBicycleRoute([{ lat: 35, lng: 135 }, { lat: 35.001, lng: 135 }])
  assert.equal(route.length, 500)
  assert.deepEqual(route[0], [35, 135])
  assert.deepEqual(route.at(-1), [35 + 599 * 0.0089, 135])
})
