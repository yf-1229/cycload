import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_RECENT_ROUTES,
  RECENT_ROUTES_KEY,
  clearRecentRoutes,
  readRecentRoutes,
  removeRecentRoute,
  saveRecentRoute,
} from './recentRoutes.ts'

function memoryStorage(initial?: string) {
  const map = new Map(initial === undefined ? [] : [[RECENT_ROUTES_KEY, initial]])
  return {
    map,
    getItem: (key: string): string | null => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: unknown) => { map.set(key, String(value)) },
    removeItem: (key: string) => { map.delete(key) },
  }
}

const route = (offset = 0) => [
  { lat: 35.681 + offset, lng: 139.767 },
  { lat: 35.69 + offset, lng: 139.78 },
]

test('stores waypoints and a timestamp only, oldest dropped past three', () => {
  const store = memoryStorage()
  const madeAt = ['2026-11-20T00:00:00.000Z', '2026-11-21T00:00:00.000Z', '2026-11-22T00:00:00.000Z', '2026-11-23T00:00:00.000Z']
  for (const [index, createdAt] of madeAt.entries()) saveRecentRoute(route(index / 1000), { storage: store, createdAt })

  const routes = readRecentRoutes(store)
  assert.equal(routes.length, MAX_RECENT_ROUTES)
  assert.deepEqual(routes.map((entry) => entry.createdAt), madeAt.slice(1).reverse())

  const stored = JSON.parse(store.map.get(RECENT_ROUTES_KEY) as string)
  assert.deepEqual(Object.keys(stored[0]).sort(), ['createdAt', 'points'])
  assert.deepEqual(Object.keys(stored[0].points[0]).sort(), ['lat', 'lng'])
})

test('saving the same waypoints again moves them to the front instead of duplicating', () => {
  const store = memoryStorage()
  saveRecentRoute(route(0), { storage: store, createdAt: '2026-11-20T00:00:00.000Z' })
  saveRecentRoute(route(1), { storage: store, createdAt: '2026-11-21T00:00:00.000Z' })
  saveRecentRoute(route(0), { storage: store, createdAt: '2026-11-22T00:00:00.000Z' })

  const routes = readRecentRoutes(store)
  assert.equal(routes.length, 2)
  assert.equal(routes[0].createdAt, '2026-11-22T00:00:00.000Z')
})

test('a storage that throws on write never throws and reports failure', () => {
  const store = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError') },
  }
  const result = saveRecentRoute(route(), { storage: store })
  assert.equal(result.ok, false)
  assert.equal(result.routes.length, 1)
})

test('a storage that throws on read or is absent leaves the app working', () => {
  const throwing = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
  assert.deepEqual(readRecentRoutes(throwing), [])
  assert.equal(saveRecentRoute(route(), { storage: throwing }).ok, false)
  assert.deepEqual(readRecentRoutes(null), [])
  assert.equal(clearRecentRoutes({ storage: null }).ok, false)
})

test('corrupt or foreign payloads read as no history', () => {
  assert.deepEqual(readRecentRoutes(memoryStorage('not json')), [])
  assert.deepEqual(readRecentRoutes(memoryStorage('"lat,lng;lat,lng"')), [])
  assert.deepEqual(readRecentRoutes(memoryStorage(JSON.stringify([
    { points: [{ lat: 35, lng: 139 }], createdAt: '2026-11-20T00:00:00.000Z' },
    { points: route(), createdAt: 'yesterday' },
    { points: [{ lat: 'a', lng: 139 }, { lat: 36, lng: 140 }], createdAt: '2026-11-20T00:00:00.000Z' },
  ]))), [])
})

test('one delete and the full clear both persist', () => {
  const store = memoryStorage()
  saveRecentRoute(route(0), { storage: store, createdAt: '2026-11-20T00:00:00.000Z' })
  saveRecentRoute(route(1), { storage: store, createdAt: '2026-11-21T00:00:00.000Z' })

  const afterDelete = removeRecentRoute('2026-11-21T00:00:00.000Z', { storage: store })
  assert.equal(afterDelete.ok, true)
  assert.deepEqual(afterDelete.routes.map((entry) => entry.createdAt), ['2026-11-20T00:00:00.000Z'])
  assert.deepEqual(readRecentRoutes(store).map((entry) => entry.createdAt), ['2026-11-20T00:00:00.000Z'])

  assert.deepEqual(clearRecentRoutes({ storage: store }), { ok: true, routes: [] })
  assert.deepEqual(readRecentRoutes(store), [])
})
