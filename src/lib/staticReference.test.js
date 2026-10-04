import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchStaticReference, clearStaticReferenceCache } from './staticReference.js'
import { distanceMeters } from './distance.js'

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

test('shipped bike-extra.geojson is drawable as-is', () => {
  // tools/import-tokyo-bike.py の出力規約を固定する: LineStringのみ、
  // 1km超の飛びなし(ローダーが丸ごと落とすため)、公式データを含むこと。
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const collection = JSON.parse(readFileSync(join(root, 'public', 'data', 'bike-extra.geojson'), 'utf8'))
  assert.equal(collection.type, 'FeatureCollection')
  assert.ok(collection.features.length > 300, 'official Tokyo data must be present')
  assert.ok(collection.features.some((feat) => String(feat.properties?.source || '').includes('東京都オープンデータ')))
  for (const feat of collection.features) {
    assert.equal(feat.geometry.type, 'LineString')
    const coords = feat.geometry.coordinates
    assert.ok(coords.length >= 2)
    for (let index = 1; index < coords.length; index++) {
      const [lngA, latA] = coords[index - 1]
      const [lngB, latB] = coords[index]
      assert.ok(distanceMeters([latA, lngA], [latB, lngB]) <= 1000, feat.properties?.name)
    }
  }
})
