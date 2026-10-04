import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { fetchStaticReference, clearStaticReferenceCache } from './staticReference.js'

beforeEach(clearStaticReferenceCache)

const bounds = { south: 35.68, west: 139.76, north: 35.7, east: 139.78 }

test('missing file is treated as empty instead of throwing', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 404 }))
  const routes = await fetchStaticReference(bounds)
  assert.deepEqual(routes, [])
})

test('LineString features inside bounds become extra routes', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { kind: 'extra', name: '都道○号', source: '東京都「自転車走行空間について」' },
        geometry: { type: 'LineString', coordinates: [[139.76, 35.68], [139.761, 35.681]] },
      },
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: [[140.5, 36.5], [140.501, 36.501]] },
      },
    ],
  }))
  const routes = await fetchStaticReference(bounds)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'extra')
  assert.equal(routes[0].source, '東京都「自転車走行空間について」')
})
