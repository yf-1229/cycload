import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchRouteCandidates } from './routeProvider.js'

test('route candidates request alternatives and normalize GeoJSON points', async (t) => {
  let requestUrl
  t.mock.method(globalThis, 'fetch', async (url) => {
    requestUrl = new URL(url)
    return Response.json({ code: 'Ok', routes: [{ distance: 1200, duration: 300, geometry: { coordinates: [[139, 35], [139.01, 35.01]] } }] })
  })
  const routes = await fetchRouteCandidates({ lat: 35, lng: 139 }, { lat: 35.01, lng: 139.01 })
  assert.equal(requestUrl.searchParams.get('alternatives'), '3')
  assert.deepEqual(routes, [{ distance: 1200, duration: 300, points: [[35, 139], [35.01, 139.01]] }])
})
