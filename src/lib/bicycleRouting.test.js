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
