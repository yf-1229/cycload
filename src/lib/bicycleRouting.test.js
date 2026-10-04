import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { clearBicycleRouteCache, fetchBicycleRoute, fetchBicycleRouteCandidates, resolveBicycleRouteUrl } from './bicycleRouting.js'
import { resetRouteThrottle } from './routing.js'

// Both of these are module-level state. Without the reset the sparse-reply
// answer from one test would answer the next test's identical request, and
// every test would also inherit the previous test's remaining second of router
// pacing and spend it waiting.
beforeEach(() => {
  clearBicycleRouteCache()
  resetRouteThrottle()
})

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

const routePoints = [{ lat: 35, lng: 135 }, { lat: 35.001, lng: 135.001 }]

async function requestedUrl(t, env, points = routePoints) {
  let requested
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested = String(url)
    return Response.json({})
  })
  await fetchBicycleRoute(points, { env })
  return requested
}

test('VITE_ROUTER_URL selects direct OSRM and strips trailing slashes', async (t) => {
  const url = await requestedUrl(t, { VITE_ROUTER_URL: 'https://router.example/bike/' })
  assert.equal(url, 'https://router.example/bike/route/v1/driving/135,35;135.001,35.001?overview=full&geometries=geojson&steps=false')
})

test('VITE_API_ENDPOINT selects the Worker route proxy', async (t) => {
  const url = await requestedUrl(t, { VITE_API_ENDPOINT: 'https://api.example' })
  assert.equal(url, 'https://api.example/api/route?coordinates=135,35;135.001,35.001')
})

test('Worker proxy URL preserves multi-point coordinates for parseRouteCoordinates', async (t) => {
  const points = [
    { lat: 35, lng: 135 },
    { lat: 35.001, lng: 135.001 },
    { lat: 35.002, lng: 135.002 },
    { lat: 35.003, lng: 135.003 },
    { lat: 35.004, lng: 135.004 },
  ]
  const url = await requestedUrl(t, { VITE_API_ENDPOINT: 'https://api.example' }, points)
  const coordinates = points.map(({ lat, lng }) => `${lng},${lat}`).join(';')
  // This decoded query string is the contract with worker/index.js's parseRouteCoordinates.
  assert.equal(new URL(url).searchParams.get('coordinates'), coordinates)
})

test('without router or API env, the public OSRM URL remains available', async (t) => {
  const url = await requestedUrl(t, {})
  assert.equal(url, 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/135,35;135.001,35.001?overview=full&geometries=geojson&steps=false')
})

test('VITE_API_ENDPOINT trailing slash does not add a double slash', async (t) => {
  const url = await requestedUrl(t, { VITE_API_ENDPOINT: 'https://api.example/' })
  assert.equal(url, 'https://api.example/api/route?coordinates=135,35;135.001,35.001')
})

// A router reply that really is a usable route for routePoints, and the
// [lat, lng] pairs it should reduce to.
const usableReply = { routes: [{ geometry: { coordinates: [[135, 35], [135, 35.001]] } }] }
const usableRoute = [[35, 135], [35.001, 135]]

function mockRouter(t, reply) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url))
    return Response.json(reply)
  })
  return calls
}

test('re-routing the same waypoints costs no second request', async (t) => {
  const calls = mockRouter(t, usableReply)
  const first = await fetchBicycleRoute(routePoints)
  const second = await fetchBicycleRoute(routePoints)
  assert.equal(calls.length, 1)
  assert.deepEqual(second, first)
})

test('a cache hit resolves without waiting for the per-tab routing slot', async (t) => {
  const calls = mockRouter(t, usableReply)
  // This first call spends the tab's 1s slot inside routing.js, so a second
  // request for the same coordinates would have to wait it out.
  await fetchBicycleRoute(routePoints)
  let settled = null
  const repeat = fetchBicycleRoute(routePoints).then((route) => { settled = route })
  // A 0ms timer runs after the microtask queue has drained but long before the
  // 1s slot a real fetch would wait for, so this is a hard threshold, not a
 // timing race.
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(settled, usableRoute)
  assert.equal(calls.length, 1)
  await repeat
})

test('moving a waypoint is a different route and is routed again', async (t) => {
  const calls = mockRouter(t, usableReply)
  await fetchBicycleRoute(routePoints)
  const dragged = [{ lat: 35, lng: 135 }, { lat: 35.001, lng: 135.002 }]
  const route = await fetchBicycleRoute(dragged)
  assert.equal(calls.length, 2)
  assert.notEqual(calls[0], calls[1])
  assert.deepEqual(route, usableRoute)
})

test('a caller mutating its route does not corrupt the route the next caller gets', async (t) => {
  const calls = mockRouter(t, usableReply)
  const first = await fetchBicycleRoute(routePoints)
  first[0][0] = 999
  first.pop()
  first.push([0, 0])
  const second = await fetchBicycleRoute(routePoints)
  assert.equal(calls.length, 1)
  assert.deepEqual(second, usableRoute)
})

test('an unusable router reply is remembered instead of re-spent on the route budget', async (t) => {
  // ~2.2km apart: the router answered, but not at a spacing the app can draw.
  const calls = mockRouter(t, { routes: [{ geometry: { coordinates: [[135, 35], [135, 35.02]] } }] })
  assert.equal(await fetchBicycleRoute(routePoints), null)
  assert.equal(await fetchBicycleRoute(routePoints), null)
  assert.equal(calls.length, 1)
})

test('an already-aborted signal still rejects rather than being served from the cache', async (t) => {
  const calls = mockRouter(t, usableReply)
  await fetchBicycleRoute(routePoints)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(fetchBicycleRoute(routePoints, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(calls.length, 1)
})

test('a failed request is not cached, so the same route is tried again', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    // 429 is what the per-IP route budget answers with, and it clears.
    if (calls === 1) return new Response('{}', { status: 429 })
    return Response.json(usableReply)
  })
  await assert.rejects(fetchBicycleRoute(routePoints), /Routing HTTP 429/)
  const route = await fetchBicycleRoute(routePoints)
  assert.equal(calls, 2)
  assert.deepEqual(route, usableRoute)
})

test('the cache evicts its oldest routes instead of growing without bound', async (t) => {
  // 80 sequential requests are worth a second of pacing each, which no test
  // should pay: a fake clock stepped a second per request makes the throttle
  // see no wait at all. The reset in beforeEach guarantees the tab's slot is
  // free, so the first of the 80 does not wait either.
  t.mock.timers.enable({ apis: ['Date'] })
  const calls = mockRouter(t, usableReply)
  // More distinct shapes than any sane bound allows, each ~140m apart so the
  // router reply is a usable route.
  const shape = (index) => [
    { lat: 35 + index * 0.0001, lng: 135 },
    { lat: 35 + index * 0.0001 + 0.001, lng: 135 },
  ]
  const request = async (index) => {
    t.mock.timers.tick(1000)
    return fetchBicycleRoute(shape(index))
  }
  for (let index = 0; index < 80; index++) await request(index)
  assert.equal(calls.length, 80)
  // The shape routed most recently is still cached...
  t.mock.timers.tick(1000)
  const recent = await fetchBicycleRoute(shape(79))
  assert.equal(calls.length, 80)
  assert.deepEqual(recent, usableRoute)
  // ...while the first shape has been evicted and has to be routed again.
  t.mock.timers.tick(1000)
  await fetchBicycleRoute(shape(0))
  assert.equal(calls.length, 81)
})

test('default route URLs keep their exact old shape for the manual path', () => {
  const coordinates = '135,35;135.001,35.001'
  assert.equal(
    resolveBicycleRouteUrl(coordinates, { VITE_ROUTER_URL: 'https://router.example/bike/' }),
    'https://router.example/bike/route/v1/driving/135,35;135.001,35.001?overview=full&geometries=geojson&steps=false',
  )
  assert.equal(
    resolveBicycleRouteUrl(coordinates, { VITE_API_ENDPOINT: 'https://api.example' }),
    'https://api.example/api/route?coordinates=135,35;135.001,35.001',
  )
})

test('alternatives and steps options extend direct and proxy URLs', () => {
  const coordinates = '135,35;135.001,35.001'
  assert.equal(
    resolveBicycleRouteUrl(coordinates, { VITE_ROUTER_URL: 'https://router.example/bike' }, { alternatives: true, steps: true }),
    'https://router.example/bike/route/v1/driving/135,35;135.001,35.001?overview=full&geometries=geojson&steps=true&alternatives=true',
  )
  assert.equal(
    resolveBicycleRouteUrl(coordinates, { VITE_API_ENDPOINT: 'https://api.example' }, { alternatives: true, steps: true }),
    'https://api.example/api/route?coordinates=135,35;135.001,35.001&alternatives=true&steps=true',
  )
})

test('candidates return both shapes with steps metadata', async (t) => {
  const reply = {
    routes: [
      { geometry: { coordinates: [[135, 35], [135, 35.001]] }, distance: 120, duration: 60, legs: [{ summary: 'A', steps: [{ ref: '246', distance: 120 }] }] },
      { geometry: { coordinates: [[135, 35], [135.001, 35.001]] }, distance: 200, duration: 100, legs: [{ summary: 'B', steps: [{ ref: '', distance: 200 }] }] },
    ],
  }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url))
    return Response.json(reply)
  })
  const candidates = await fetchBicycleRouteCandidates(routePoints)
  assert.equal(candidates.length, 2)
  assert.deepEqual(candidates[0].points, [[35, 135], [35.001, 135]])
  assert.equal(candidates[0].summary, 'A')
  assert.equal(candidates[1].summary, 'B')
  assert.match(calls[0], /alternatives=true/)
  assert.match(calls[0], /steps=true/)
})

test('sparse candidate shapes are filtered instead of rejecting the pair', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    routes: [
      { geometry: { coordinates: [[135, 35], [135, 35.02]] }, distance: 1, legs: [{ steps: [] }] },
      { geometry: { coordinates: [[135, 35], [135, 35.001]] }, distance: 2, legs: [{ steps: [] }] },
    ],
  }))
  const candidates = await fetchBicycleRouteCandidates(routePoints)
  assert.equal(candidates.length, 1)
  assert.deepEqual(candidates[0].points, [[35, 135], [35.001, 135]])
})

test('candidates reject a too-sparse waypoint pair before routing', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('{}') })
  await assert.rejects(
    fetchBicycleRouteCandidates([{ lat: 35, lng: 135 }, { lat: 35.01, lng: 135 }]),
    RangeError,
  )
  assert.equal(calls, 0)
})
