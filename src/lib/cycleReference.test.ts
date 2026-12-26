import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildOverpassQuery,
  parseOverpassCycleways,
  parseBikeInfraRoutes,
  fetchCycleReference,
  clearCycleReferenceCache,
  isReferenceBoundsAllowed,
  referenceCacheKey,
  resolveBikeInfraUrl,
  referenceStyleFor,
  describeCyclewayTags,
  REFERENCE_KIND_STYLES,
  getQueryDetail,
  isOsmSource,
  CYCLE_REFERENCE_MIN_ZOOM,
} from './cycleReference.ts'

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
  assert.match(query, /route"="bicycle/)
  // 標準は軽量にするため歩行者自転車道を含まない。routeは件数が少なく軽いので含む。
  assert.doesNotMatch(query, /bicycle_road/)
})

test('full detail adds shared paths only for narrow zoomed-in bounds', () => {
  const narrow = { south: 35.68, west: 139.76, north: 35.71, east: 139.79 }
  const wide = { south: 35.68, west: 139.76, north: 35.78, east: 139.86 }
  assert.equal(getQueryDetail(bounds, 13), 'standard')
  assert.equal(getQueryDetail(bounds, 14), 'full')
  assert.equal(getQueryDetail(bounds, 15), 'full')
  assert.equal(getQueryDetail(wide, 15), 'standard')
  assert.equal(getQueryDetail(wide, 14), 'standard')
  assert.equal(getQueryDetail(narrow, 14), 'full')
  assert.equal(getQueryDetail(narrow, 15), 'full')
  assert.equal(getQueryDetail(narrow, 16), 'full')
  const full = buildOverpassQuery(narrow, { detail: 'full' })
  assert.match(full, /bicycle/)
  assert.match(full, /bicycle_road/)
})

test('query bounds response size and server time', () => {
  // 巨大応答のJSONパース待ちが遅さの主因のため、上限と短いサーバtimeoutを固定する。
  const query = buildOverpassQuery(bounds)
  assert.match(query, /\[timeout:10\]/)
  assert.match(query, /out geom 800/)
})

test('parse classifies lane/track/dedicated', () => {
  const routes = parseOverpassCycleways({
    elements: [
      { type: 'way', id: 1, tags: { highway: 'tertiary', cycleway: 'lane' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] },
      { type: 'way', id: 2, tags: { highway: 'primary', 'cycleway:both': 'track' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] },
      { type: 'way', id: 3, tags: { highway: 'cycleway' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] },
      { type: 'way', id: 6, tags: { highway: 'path', bicycle: 'designated', foot: 'designated' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] },
      { type: 'node', id: 4 },
      { type: 'way', id: 5, tags: {}, geometry: [{ lat: 35.68, lon: 139.76 }] },
    ],
  })
  assert.equal(routes.length, 4)
  assert.equal(routes[0].kind, 'lane')
  assert.equal(routes[1].kind, 'track')
  assert.equal(routes[2].kind, 'dedicated')
  assert.equal(routes[3].kind, 'shared_path')
  assert.deepEqual(routes[0].points[0], [35.68, 139.76])
})

// cycleReference.ts is still untyped, so fetchCycleReference's destructured
// options param rejects zoom/env/signal keys; the options literals are cast with
// `as never` (assignable to anything) until the lib is typed.
test('fetch is cached and a failure is not cached', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return Response.json({
      elements: [{ type: 'way', id: 10, tags: { cycleway: 'lane' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] }],
    })
  })
  const first = await fetchCycleReference(bounds, { zoom: 15 } as never)
  assert.equal(calls, 1)
  assert.equal(first.cached, false)
  const second = await fetchCycleReference(bounds, { zoom: 15 } as never)
  assert.equal(calls, 1)
  assert.equal(second.cached, true)
  // A caller mutating its copy must not corrupt the cache.
  second.routes[0].points[0][0] = 999
  const third = await fetchCycleReference(bounds, { zoom: 15 } as never)
  assert.notEqual(third.routes[0].points[0][0], 999)
})

test('fetch rejects disallowed bounds before networking', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('{}') })
  await assert.rejects(fetchCycleReference(bounds, { zoom: CYCLE_REFERENCE_MIN_ZOOM - 1 } as never), RangeError)
  assert.equal(calls, 0)
})

test('a 429 falls back to the next mirror instead of failing', async (t) => {
  const requested: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    requested.push(String(url))
    if (requested.length === 1) return new Response('{}', { status: 429 })
    return Response.json({
      elements: [{ type: 'way', id: 11, tags: { cycleway: 'lane' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] }],
    })
  })
  const result = await fetchCycleReference(bounds, { zoom: 15 } as never)
  assert.equal(requested.length, 2)
  assert.equal(result.routes.length, 1)
  assert.equal(result.cached, false)
})

test('all mirrors failing surfaces the last HTTP status', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 504 }))
  await assert.rejects(
    fetchCycleReference(bounds, { zoom: 15, endpoints: ['https://a.example', 'https://b.example'] } as never),
    /HTTP 504/,
  )
})

test('parse expands bicycle route relations into member lines', () => {
  const routes = parseOverpassCycleways({
    elements: [
      {
        type: 'relation', id: 100, tags: { route: 'bicycle', name: 'りんりんロード', network: 'rcn' },
        members: [
          { type: 'way', ref: 1, role: '', geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] },
          { type: 'way', ref: 2, role: '' },
        ],
      },
      { type: 'relation', id: 101, tags: { route: 'hiking', name: '登山道' }, members: [] },
    ],
  })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'route')
  assert.equal(routes[0].name, 'りんりんロード')
  assert.match(routes[0].id, /osm-rel-100-1/)
})

test('cache key rounds panning jitter', () => {
  const a = referenceCacheKey(bounds)
  const b = referenceCacheKey({ south: 35.68004, west: 139.76004, north: 35.70004, east: 139.78004 })
  assert.equal(a, b)
})

test('cache separates standard and full detail', () => {
  assert.notEqual(referenceCacheKey(bounds, 'standard'), referenceCacheKey(bounds, 'full'))
})

test('proxy URL is null without an API endpoint', () => {
  assert.equal(resolveBikeInfraUrl(bounds, 'standard', {}), null)
})

test('proxy URL carries bounds and detail', () => {
  const url = resolveBikeInfraUrl(bounds, 'full', { VITE_API_ENDPOINT: 'https://api.example/' })
  assert.equal(
    url,
    'https://api.example/api/bike-infra?south=35.68&west=139.76&north=35.7&east=139.78&detail=full',
  )
})

const overpassWay = {
  elements: [{ type: 'way', id: 20, tags: { cycleway: 'lane' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] }],
}

test('proxy success answers without touching Overpass', async (t) => {
  const requested: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    requested.push(String(url))
    return Response.json(overpassWay)
  })
  const result = await fetchCycleReference(bounds, { zoom: 15, env: { VITE_API_ENDPOINT: 'https://api.example' } } as never)
  assert.equal(requested.length, 1)
  assert.match(requested[0], /\/api\/bike-infra\?/)
  assert.equal(result.routes.length, 1)
  assert.equal(result.cached, false)
})

test('OSM sources are recognised in both spellings the importer and the proxy use', () => {
  for (const source of ['osm', 'osm-route', 'OpenStreetMap', 'openstreetmap']) {
    assert.equal(isOsmSource(source), true, source)
  }
  for (const source of ['東京都オープンデータカタログ「自転車走行空間について」', '', null, undefined, 'osmosis']) {
    assert.equal(isOsmSource(source), false, String(source))
  }
})

test('truncated D1 answers keep the warning through a cache hit', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    source: 'd1',
    truncated: true,
    routes: [{ id: 'geo-1', kind: 'lane', points: [[35.68, 139.76], [35.681, 139.761]], source: 'OpenStreetMap' }],
  }))
  const env = { VITE_API_ENDPOINT: 'https://api.example' }
  const first = await fetchCycleReference(bounds, { zoom: 15, env } as never)
  assert.equal(first.truncated, true)
  const cached = await fetchCycleReference(bounds, { zoom: 15, env } as never)
  assert.equal(cached.cached, true)
  assert.equal(cached.truncated, true)
})

test('a complete D1 answer is not labelled truncated', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    source: 'd1',
    routes: [{ id: 'geo-1', kind: 'lane', points: [[35.68, 139.76], [35.681, 139.761]], source: 'OpenStreetMap' }],
  }))
  const result = await fetchCycleReference(bounds, { zoom: 15, env: { VITE_API_ENDPOINT: 'https://api.example' } } as never)
  assert.equal(result.truncated, false)
})

test('proxy rate limit is not bypassed via direct fetch', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return new Response('{}', { status: 429 })
  })
  await assert.rejects(
    fetchCycleReference(bounds, { zoom: 15, env: { VITE_API_ENDPOINT: 'https://api.example' } } as never),
    /HTTP 429/,
  )
  assert.equal(calls, 1)
})

test('proxy failure falls back to direct Overpass', async (t) => {
  const requested: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    requested.push(String(url))
    if (requested.length === 1) return new Response('{}', { status: 502 })
    return Response.json(overpassWay)
  })
  const result = await fetchCycleReference(bounds, { zoom: 15, env: { VITE_API_ENDPOINT: 'https://api.example' } } as never)
  assert.equal(requested.length, 2)
  assert.match(requested[0], /\/api\/bike-infra\?/)
  assert.match(requested[1], /overpass/)
  assert.equal(result.routes.length, 1)
})

test('proxy and direct both failing surfaces the proxy message', async (t) => {
  const requested: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    requested.push(String(url))
    if (requested.length === 1) {
      return new Response(JSON.stringify({ error: '自転車参照データに接続できません' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    throw new TypeError('fetch failed')
  })
  await assert.rejects(
    fetchCycleReference(bounds, { zoom: 15, env: { VITE_API_ENDPOINT: 'https://api.example' } } as never),
    /自転車参照データに接続できません/,
  )
  assert.equal(requested.length, 4)
})

test('user abort propagates instead of falling back', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('{}') })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    fetchCycleReference(bounds, { zoom: 15, env: { VITE_API_ENDPOINT: 'https://api.example' }, signal: controller.signal } as never),
    { name: 'AbortError' },
  )
  assert.equal(calls, 0)
})

test('every kind maps to a legend style group', () => {
  const kinds = ['dedicated', 'track', 'lane', 'shared', 'shared_path', 'bicycle_road', 'route', 'extra', 'other', 'unknown-kind']
  for (const kind of kinds) {
    const style = referenceStyleFor(kind)
    assert.match(style.color, /^#[0-9a-f]{6}$/)
  }
  assert.equal(REFERENCE_KIND_STYLES.length, 4)
  assert.equal(referenceStyleFor('route').color, '#6a1b9a')
  assert.ok(referenceStyleFor('shared').dashArray)
  assert.ok(!('dashArray' in referenceStyleFor('lane')))
})

test('tag details surface width, sides and direction without inventing', () => {
  assert.deepEqual(
    describeCyclewayTags({ 'cycleway:both:width': '2.5', 'cycleway:both': 'lane', oneway: 'yes' }),
    { width: '2.5m', sides: '両側', direction: '一方通行' },
  )
  assert.deepEqual(
    describeCyclewayTags({ 'cycleway:left': 'track', 'oneway:bicycle': 'no' }),
    { width: null, sides: '左側', direction: '自転車は双方向可' },
  )
  assert.deepEqual(describeCyclewayTags({}), { width: null, sides: null, direction: null })
  assert.deepEqual(describeCyclewayTags(null), { width: null, sides: null, direction: null })
})

test('D1 routes parse into drawable lines and keep their stored kind/source', () => {
  const routes = parseBikeInfraRoutes({
    routes: [
      { id: 'geo-1', kind: 'lane', name: '青山通り', source: 'osm', points: [[35.68, 139.76], [35.681, 139.761]] },
      { id: 'geo-2', kind: 'extra', name: null, source: '東京都オープンデータ', points: [[35.68, 139.76], [35.681, 139.762]] },
      { id: 'geo-bad', kind: 'lane', points: [[35.68, 139.76]] },
    ],
  })
  assert.equal(routes.length, 2)
  assert.equal(routes[0].kind, 'lane')
  assert.equal(routes[0].source, 'osm')
  assert.deepEqual(routes[0].points, [[35.68, 139.76], [35.681, 139.761]])
  assert.equal(routes[1].name, null)
  assert.equal(routes[1].source, '東京都オープンデータ')
})

test('an Overpass-shaped proxy response still parses through the same entry point', () => {
  const routes = parseBikeInfraRoutes(overpassWay)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'lane')
})
