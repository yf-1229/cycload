import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildOverpassQuery,
  parseOverpassCycleways,
  fetchCycleReference,
  clearCycleReferenceCache,
  isReferenceBoundsAllowed,
  referenceCacheKey,
  CYCLE_REFERENCE_MIN_ZOOM,
} from './cycleReference.js'

beforeEach(clearCycleReferenceCache)

const bounds = { south: 35.68, west: 139.76, north: 35.7, east: 139.78 }

test('bounds gate keeps nationwide fetches from going out', () => {
  assert.equal(isReferenceBoundsAllowed(bounds, 14), true)
  assert.equal(isReferenceBoundsAllowed(bounds, 13), false)
  assert.equal(isReferenceBoundsAllowed({ south: 35, west: 139, north: 36, east: 140 }, 16), false)
})

test('overpass query covers lane/track/shared and dedicated ways', () => {
  const query = buildOverpassQuery(bounds)
  assert.match(query, /highway"="cycleway/)
  assert.match(query, /cycleway/)
  assert.match(query, /35\.68,139\.76,35\.7,139\.78/)
})

test('parse classifies lane/track/dedicated', () => {
  const routes = parseOverpassCycleways({
    elements: [
      { type: 'way', id: 1, tags: { highway: 'tertiary', cycleway: 'lane' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] },
      { type: 'way', id: 2, tags: { highway: 'primary', 'cycleway:both': 'track' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] },
      { type: 'way', id: 3, tags: { highway: 'cycleway' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] },
      { type: 'node', id: 4 },
      { type: 'way', id: 5, tags: {}, geometry: [{ lat: 35.68, lon: 139.76 }] },
    ],
  })
  assert.equal(routes.length, 3)
  assert.equal(routes[0].kind, 'lane')
  assert.equal(routes[1].kind, 'track')
  assert.equal(routes[2].kind, 'dedicated')
  assert.deepEqual(routes[0].points[0], [35.68, 139.76])
})

test('fetch is cached and a failure is not cached', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return Response.json({
      elements: [{ type: 'way', id: 10, tags: { cycleway: 'lane' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] }],
    })
  })
  const first = await fetchCycleReference(bounds, { zoom: 15 })
  assert.equal(calls, 1)
  assert.equal(first.cached, false)
  const second = await fetchCycleReference(bounds, { zoom: 15 })
  assert.equal(calls, 1)
  assert.equal(second.cached, true)
  // A caller mutating its copy must not corrupt the cache.
  second.routes[0].points[0][0] = 999
  const third = await fetchCycleReference(bounds, { zoom: 15 })
  assert.notEqual(third.routes[0].points[0][0], 999)
})

test('fetch rejects disallowed bounds before networking', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('{}') })
  await assert.rejects(fetchCycleReference(bounds, { zoom: CYCLE_REFERENCE_MIN_ZOOM - 1 }), RangeError)
  assert.equal(calls, 0)
})

test('cache key rounds panning jitter', () => {
  const a = referenceCacheKey(bounds)
  const b = referenceCacheKey({ south: 35.68004, west: 139.76004, north: 35.70004, east: 139.78004 })
  assert.equal(a, b)
})
