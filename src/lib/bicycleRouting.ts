import { MAX_POINT_INTERVAL_METERS, MAX_ROAD_POINTS, distanceMeters, limitPathPoints } from './distance.ts'
import { fetchRoutedBike } from './routing.ts'
import { configuredApiEndpoint } from './apiEndpoint.ts'
import type { BuildEnv, LatLng, LatLngTuple, RouteCandidate } from './types.ts'

// A resolved route is up to MAX_ROAD_POINTS (500) [lat, lng] pairs — tens of
// kilobytes of small arrays — so an unbounded map would retain every waypoint
// shape the user ever drew. 16 entries still covers the repeats this exists for
// (undo, delete-and-re-add, dragging a point back) while capping the worst case
// at roughly 0.7 MB of coordinate pairs, which a tab that is also holding a tile
// map will not notice.
const ROUTE_CACHE_LIMIT = 16

// Last resort of the router ladder below, and the only cross-origin router that
// answers the nearest service, so every request shape names it by constant
// instead of repeating the string.
const PUBLIC_BICYCLE_ROUTER = 'https://routing.openstreetmap.de/routed-bike'

// The OSRM nearest service answers a single tap by dragging it onto the closest
// road, however far that road is. Uncapped, a tap in a park lands on a street a
// block away: one wrong position replaced by a different wrong one. Past this
// the tap is simply not near a road, and the user's own point is the better answer.
const MAX_SNAP_METERS = 50

/**
 * Resolved routes and snapped points, keyed by the exact coordinates string
 * sent to the router, in insertion order: Map iterates oldest-first, so
 * re-inserting on a read leaves the first key as the least recently used one.
 * The values are private snapshots — they are copied out, never handed out.
 *
 * One cache serves both request shapes. A snap's key is a single `lng,lat`
 * pair and a route key always contains `;`, so the two can never collide.
 */
const routeCache = new Map<string, LatLngTuple[] | null>()

// The cached snapshot is private: every caller receives its own outer array and
// its own [lat, lng] pairs, so a caller that mutates what it was handed — React
// state, GPX export — cannot corrupt the answer the
// next caller gets. A shallow copy of the outer array would leave the inner
// pairs aliased and would hand the same pair instances to two callers.
const copyRoute = (route: LatLngTuple[]): LatLngTuple[] => route.map(([lat, lng]) => [lat, lng] as LatLngTuple)

/** undefined means miss; a cached value is a route array or null. */
function readCachedRoute(coordinates: string): LatLngTuple[] | null | undefined {
  if (!routeCache.has(coordinates)) return undefined
  // has() above guarantees a value (possibly null), never undefined.
  const route = routeCache.get(coordinates) as LatLngTuple[] | null
  routeCache.delete(coordinates)
  routeCache.set(coordinates, route)
  return route === null ? null : copyRoute(route)
}

function writeCachedRoute(coordinates: string, route: LatLngTuple[] | null): void {
  routeCache.delete(coordinates)
  // The caller's array is not the cache's: storing a copy keeps a later
  // mutation of the returned value from reaching back into the cache.
  routeCache.set(coordinates, route === null ? null : copyRoute(route))
  if (routeCache.size > ROUTE_CACHE_LIMIT) routeCache.delete(routeCache.keys().next().value as string)
}

/**
 * Mirrors the pre-flight abort check in routing.js. A cache hit never enters
 * fetchRoutedBike, so the check is repeated here to keep an already-aborted
 * signal rejecting exactly as it does on a miss. The message and the name must
 * stay identical to routing.js's, which owns the other definition of it.
 */
function throwIfAborted(signal?: AbortSignal | null): void {
  if (!signal?.aborted) return
  const error = new Error('ルート検索を中止しました')
  error.name = 'AbortError'
  throw error
}

/**
 * Empties the route cache. Exported for tests: a module-level cache would
 * otherwise let one test's answer answer the next test's identical request.
 */
export function clearBicycleRouteCache() {
  routeCache.clear()
}

/**
 * The router ladder, shared by every request shape: a self-hosted router, then
 * the Worker proxy, then the public demo server. `proxied` marks the Worker,
 * which serves the route service and nothing else.
 */
function resolveRouterBase(env?: BuildEnv): { base: string; proxied: boolean } {
  const routerUrl = env === undefined ? import.meta.env?.VITE_ROUTER_URL : env?.VITE_ROUTER_URL
  // osrm-routed emits no CORS headers. A direct self-hosted router therefore
  // needs a CORS-enabled reverse proxy; the Worker proxy also centralizes
  // cross-user rate limiting and lets its upstream change without a client rebuild.
  if (routerUrl) return { base: routerUrl.replace(/\/+$/, ''), proxied: false }
  // The endpoint resolution (prod default / env override / 'demo') is shared
  // with storage.ts and cycleReference.ts in apiEndpoint.ts.
  const apiEndpoint = configuredApiEndpoint(env)
  // Prefer the Worker proxy by default: it solves CORS and cross-user rate
  // limiting together, and its upstream can later change without a rebuild.
  if (apiEndpoint) return { base: `${apiEndpoint.replace(/\/+$/, '')}/api`, proxied: true }
  return { base: PUBLIC_BICYCLE_ROUTER, proxied: false }
}

/**
 * Resolve the bicycle router at request time so Vite env values are read in the
 * client, while callers/tests may pass an explicit env object.
 *
 * options.alternatives asks for up to 2 shapes for one waypoint pair (measured
 * on routing.openstreetmap.de), so the user can compare a main-road line
 * against a quieter one. options.steps returns per-step name/ref/distance for
 * the arterial-share estimate. Both default off so the manual-drawing path
 * keeps its exact old URL and payload size.
 */
export function resolveBicycleRouteUrl(coordinates: string, env?: BuildEnv, options: { alternatives?: boolean; steps?: boolean } = {}): string {
  const wantAlternatives = Boolean(options?.alternatives)
  const wantSteps = Boolean(options?.steps)
  const stepsParam = wantSteps ? 'true' : 'false'
  const alternativesSuffix = wantAlternatives ? '&alternatives=true' : ''
  const { base, proxied } = resolveRouterBase(env)
  if (proxied) {
    // One proxy request is one rate-limit row even with alternatives=true.
    const proxyUrl = `${base}/route?coordinates=${coordinates}`
    if (!wantAlternatives && !wantSteps) return proxyUrl
    return `${proxyUrl}${wantAlternatives ? '&alternatives=true' : ''}${wantSteps ? '&steps=true' : ''}`
  }
  return `${base}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=${stepsParam}${alternativesSuffix}`
}

/**
 * Snaps all selected waypoints to an OpenStreetMap bicycle route. The public
 * service is intentionally isolated here so it can be replaced with a
 * self-hosted router without changing the UI.
 *
 * Both the requested waypoints and the router's own geometry are rejected when
 * any two consecutive points are more than MAX_POINT_INTERVAL_METERS apart, so
 * neither a sparse user selection nor a sparse reply can inflate the stored road
 * into something far longer than the user drew.
 *
 * Resolved results are memoized in a bounded LRU keyed by the exact coordinates
 * string, because the same waypoint set comes back constantly — undo, deleting
 * a point and putting it back, dragging a point back where it was — and each of
 * those spent a full network round trip on a byte-identical answer. Those
 * repeats also spend the Worker proxy's budget of 90 requests per minute per
 * IP, and the 429 that budget produces is exactly what degrades into a silent
 * straight-line fallback.
 *
 * Only resolved answers are cached. `null` is cached: the router replied, its
 * geometry simply cannot be drawn at MAX_POINT_INTERVAL_METERS spacing, and
 * asking again spends budget to reach the same fallback. A thrown error is not
 * cached: that is a transport failure — 429, offline, a non-OK upstream — which
 * the next identical request can get past, and pinning it would leave the route
 * broken for the rest of the session.
 *
 * In-flight requests are deliberately not shared between callers. App.jsx
 * aborts and re-fires only when the waypoint shape actually changes, so two
 * concurrent requests for one coordinate string do not occur, and handing the
 * same promise to callers holding different AbortControllers would let one
 * caller's abort cancel another caller's route for no measurable gain.
 */
export async function fetchBicycleRoute(points: unknown, { signal, env, allowSparse = false }: { signal?: AbortSignal; env?: BuildEnv; allowSparse?: boolean } = {}): Promise<LatLngTuple[] | null> {
  if (!Array.isArray(points) || points.length < 2) return null
  // The spacing rule protects what gets stored and shared. The planner's own
  // waypoints are not stored: its drawn line is the router's reply, which is
  // dense, and what the share link carries is the expanded waypoint list. A
  // second tap on the far side of town is therefore a legitimate request, so
  // `allowSparse` skips the check for the caller that has already expanded its
  // list — see fetchBicycleRouteCandidates for the same option.
  if (!allowSparse && points.slice(1).some((point, index) => distanceMeters(points[index], point) > MAX_POINT_INTERVAL_METERS)) {
    throw new RangeError('point interval too long')
  }
  const coordinates = points.map(({ lat, lng }) => `${lng},${lat}`).join(';')
  // The cache is read above the throttle on purpose: fetchRoutedBike waits for
  // the next per-tab 1s slot before it fetches, so a hit routed through it
  // would spend up to a second of dead time — the exact cost the cache removes.
  throwIfAborted(signal)
  const cached = readCachedRoute(coordinates)
  if (cached !== undefined) return cached
  const url = resolveBicycleRouteUrl(coordinates, env)
  const res = await fetchRoutedBike(url, { signal })
  if (!res.ok) throw new Error(`Routing HTTP ${res.status}`)
  const data = await res.json()
  const route = data.routes?.[0]
  const coordinatesOut = route?.geometry?.coordinates
  const resolved = Array.isArray(coordinatesOut) && coordinatesOut.length >= 2
    ? reduceRoutePoints(coordinatesOut.map(([lng, lat]: [unknown, unknown]) => [lat, lng] as LatLngTuple))
    : null
  writeCachedRoute(coordinates, resolved)
  return resolved
}

const asPoint = (pair: LatLngTuple): LatLng => ({ lat: pair[0], lng: pair[1] })

/**
 * Moves one tapped point onto the nearest bicycle road, so an information
 * report cannot be pinned inside a building, a park or a field.
 *
 * Returns a `{ lat, lng }` point, or null when the router cannot answer
 * usefully: null means "leave the tap where the user put it", so nothing here
 * throws for a router-side problem — a dead router must never cost the user
 * the submission they were already making. An abort is not a router problem
 * and propagates.
 *
 * The answer is memoized in the same LRU as routes, including a null: the
 * router already answered, and asking again spends budget to reach the same
 * fallback. A thrown transport error is not cached, like the route path's.
 */
export async function snapPointToRoad(point: LatLng | null | undefined, { signal, env }: { signal?: AbortSignal; env?: BuildEnv } = {}): Promise<LatLng | null> {
  const { lat, lng } = point ?? {}
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  const coordinates = `${lng},${lat}`
  // Read above the throttle for the same reason as fetchBicycleRoute: a hit
  // routed through fetchRoutedBike would spend up to a second of dead time.
  throwIfAborted(signal)
  const cached = readCachedRoute(coordinates)
  if (cached !== undefined) return cached ? asPoint(cached[0]) : null
  const { base, proxied } = resolveRouterBase(env)
  // The Worker has no nearest route, and one is not worth adding: this is one
  // request per tap, not a route stream, and the public demo server sends CORS
  // headers while the 1s pacing in routing.js already holds the tab to the
  // public router's published policy.
  const nearestBase = proxied ? PUBLIC_BICYCLE_ROUTER : base
  let reply
  try {
    const res = await fetchRoutedBike(`${nearestBase}/nearest/v1/driving/${coordinates}`, { signal })
    if (!res.ok) return null
    reply = await res.json()
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error
    return null
  }
  const waypoint = reply?.code === 'Ok' ? reply.waypoints?.[0] : null
  const [snappedLng, snappedLat] = waypoint?.location ?? []
  const snapped: LatLngTuple[] | null = Number.isFinite(snappedLat) && Number.isFinite(snappedLng) && waypoint.distance <= MAX_SNAP_METERS
    ? [[snappedLat, snappedLng]]
    : null
  writeCachedRoute(coordinates, snapped)
  return snapped ? asPoint(snapped[0]) : null
}

function reduceRoutePoints(points: LatLngTuple[]): LatLngTuple[] | null {
  // A gap here comes from the router, not from the user, so blaming the drawn
  // points with "point interval too long" would be wrong. Returning null sends the
  // caller down the straight-line fallback, which at least tells the truth.
  if (points.slice(1).some((point, index) => distanceMeters(points[index], point) > MAX_POINT_INTERVAL_METERS)) {
    return null
  }
  if (points.length <= MAX_ROAD_POINTS) return points
  const reduced = [points[0]]
  let lastIndex = 0
  for (let index = 1; index < points.length; index++) {
    if (distanceMeters(points[lastIndex], points[index]) <= MAX_POINT_INTERVAL_METERS) continue
    // Unreachable while the gap check above holds, but never blame the user for it.
    if (index - 1 === lastIndex) return null
    reduced.push(points[index - 1])
    lastIndex = index - 1
  }
  // points.length >= 2 is guaranteed by the gap check above, so .at(-1) is set.
  if (lastIndex !== points.length - 1) reduced.push(points.at(-1) as LatLngTuple)
  // A very long route can still reduce to more points than a road report may
  // carry. Sampling down keeps a usable, if coarser, line instead of failing.
  return limitPathPoints(reduced, MAX_ROAD_POINTS)
}

/**
 * Fetch up to 2 genuinely different shapes for one waypoint pair, with the
 * per-step name/ref/distance needed for the arterial-share estimate.
 *
 * This is the auto-proposal path (exactly 2 waypoints in the UI): one proxy
 * request returns both candidates, so comparing main-road vs quiet costs no
 * extra rate-limit row. Sparse or over-long router replies are filtered out
 * rather than thrown — a sparse reply blames the router, not the user's two
 * points — so callers only see drawable candidates, possibly an empty list.
 * Failures (429, offline, non-OK) still throw so the caller can show them.
 *
 * Deliberately uncached: the single-route LRU is keyed by coordinates alone
 * and holds one resolved line, while this returns a list with steps metadata.
 * Auto-proposal is button-triggered, not per-keystroke, so the repeat traffic
 * the cache exists for (undo, drag-back) does not occur here.
 */
export async function fetchBicycleRouteCandidates(points: unknown, { signal, env, allowSparse = false }: { signal?: AbortSignal; env?: BuildEnv; allowSparse?: boolean } = {}): Promise<RouteCandidate[]> {
  if (!Array.isArray(points) || points.length < 2) return []
  // OSRM answers with alternatives only for a two-coordinate request, so this
  // call is always made with the route's two end waypoints. On a route longer
  // than 1km those two are further apart than the planner's spacing rule, which
  // is why `allowSparse` exists: the spacing rule protects stored and shared
  // waypoint lists, while this call returns geometry the caller re-samples into
  // a legal list before adopting it (sampleRoutePoints). Without it, 別ルート was
  // only ever usable on a hop shorter than 1km.
  if (!allowSparse && points.slice(1).some((point, index) => distanceMeters(points[index], point) > MAX_POINT_INTERVAL_METERS)) {
    throw new RangeError('point interval too long')
  }
  const coordinates = points.map(({ lat, lng }) => `${lng},${lat}`).join(';')
  throwIfAborted(signal)
  const url = resolveBicycleRouteUrl(coordinates, env, { alternatives: true, steps: true })
  const res = await fetchRoutedBike(url, { signal })
  if (!res.ok) throw new Error(`Routing HTTP ${res.status}`)
  const data = await res.json()
  const routes = Array.isArray(data.routes) ? data.routes : []
  const candidates: RouteCandidate[] = []
  for (const route of routes) {
    const coordinatesOut = route?.geometry?.coordinates
    if (!Array.isArray(coordinatesOut) || coordinatesOut.length < 2) continue
    const resolved = reduceRoutePoints(coordinatesOut.map(([lng, lat]: [unknown, unknown]) => [lat, lng] as LatLngTuple))
    if (!resolved) continue
    const steps = Array.isArray(route?.legs)
      ? route.legs.flatMap((leg: { steps?: unknown }) => Array.isArray(leg.steps) ? leg.steps : [])
      : []
    candidates.push({
      points: resolved,
      distance: Number.isFinite(route?.distance) ? route.distance : null,
      duration: Number.isFinite(route?.duration) ? route.duration : null,
      summary: typeof route?.legs?.[0]?.summary === 'string' ? route.legs[0].summary : '',
      steps,
    })
    if (candidates.length >= 2) break
  }
  return candidates
}
