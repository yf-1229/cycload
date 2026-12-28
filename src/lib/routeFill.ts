import {
  MAX_POINT_INTERVAL_METERS,
  MAX_ROUTE_PLANNER_POINTS,
  distanceMeters,
} from './distance.ts'
import type { AnyPoint, LatLng, RouteEditResult, RouteEditReason, RoutePoint } from './types.ts'

// Drawing a route used to mean one tap per kilometre: a tap further than 1km
// from the previous waypoint was refused, so a 5km trip across town was five
// precise taps before the line even appeared. The spacing rule itself has to
// stay (the share link and the Android navigator both rely on consecutive
// points being within 1km), so instead of refusing the far tap, the straight run
// between the two taps is filled with intermediate waypoints. The router then
// snaps the whole line to real bicycle roads, and the list the user edits still
// honours every invariant: no gap over 1km, no more than 50 points.

// The fill is interpolated in degrees while distanceMeters() measures at the
// mean latitude of a pair, so a sub-segment can come out a fraction of a
// percent longer than the distance that sized it. Sizing at 90% of the cap
// keeps every produced gap strictly inside 1km instead of relying on rounding.
const FILL_SAFETY = 0.9

function stepCount(meters: number, maxGap: number): number {
  return Math.max(1, Math.ceil(meters / (maxGap * FILL_SAFETY)))
}

/** Waypoints strictly between `from` and `to`, so that every gap is <= maxGap. */
export function fillBetween(from: LatLng, to: LatLng, { maxGap = MAX_POINT_INTERVAL_METERS }: { maxGap?: number } = {}): RoutePoint[] {
  if (!from || !to) return []
  const meters = distanceMeters(from, to)
  const steps = stepCount(meters, maxGap)
  if (steps <= 1) return []
  const points: RoutePoint[] = []
  for (let index = 1; index < steps; index += 1) {
    const ratio = index / steps
    points.push({
      lat: from.lat + (to.lat - from.lat) * ratio,
      lng: from.lng + (to.lng - from.lng) * ratio,
      // `auto` marks a point nobody chose. The two-point features ignore it, and
      // the router is asked only about the chosen ones: routing through the
      // fillers made the router visit each in turn, snapping every one to the
      // nearest street and turning one straight 8.3km line into a 15km zig-zag.
      auto: true,
    })
  }
  return points
}

/**
 * Expand a waypoint list so no two neighbours are further apart than `maxGap`.
 * Returned as a result object because the caller has to say why a tap that
 * needed too many filler points was not taken, rather than silently dropping it.
 *
 * Gaps already inside `maxGap` are legal and stay exactly as the rider drew
 * them: the 0.9 sizing only governs how *new* fill steps are cut, never whether
 * an existing ~1km spacing needs a filler. Re-filling sub-cap gaps doubled the
 * count of a dense share link (whose gaps may sit anywhere up to 1km) and
 * refused its next edit at the 50-point cap.
 */
export function expandRoutePoints(points: unknown, { maxGap = MAX_POINT_INTERVAL_METERS, limit = MAX_ROUTE_PLANNER_POINTS }: { maxGap?: number; limit?: number } = {}): RouteEditResult {
  const list: RoutePoint[] = Array.isArray(points) ? points.filter(Boolean) : []
  if (list.length < 2) return { ok: true, points: list, added: 0 }
  const result: RoutePoint[] = [list[0]]
  for (let index = 1; index < list.length; index += 1) {
    if (distanceMeters(list[index - 1], list[index]) > maxGap) {
      result.push(...fillBetween(list[index - 1], list[index], { maxGap }), list[index])
    } else {
      result.push(list[index])
    }
  }
  if (result.length > limit) return { ok: false, reason: 'too-many', points: list, added: 0, required: result.length }
  return { ok: true, points: result, added: result.length - list.length }
}

/** How many waypoints a tap chain would need, without building it. Matches
 * expandRoutePoints exactly: sub-cap gaps are not re-filled. */
export function expandedRoutePointCount(points: unknown, { maxGap = MAX_POINT_INTERVAL_METERS }: { maxGap?: number } = {}): number {
  const list: RoutePoint[] = Array.isArray(points) ? points.filter(Boolean) : []
  let total = list.length === 0 ? 0 : 1
  for (let index = 1; index < list.length; index += 1) {
    const meters = distanceMeters(list[index - 1], list[index])
    total += meters > maxGap ? stepCount(meters, maxGap) : 1
  }
  return total
}

/**
 * Resample a drawn line into planner waypoints no more than `maxGap` apart.
 * Used when an alternative the user picked becomes the route: its geometry is
 * already resolved, and turning it back into a legal waypoint list is what
 * keeps editing, sharing and the app handoff working on it.
 * The first and last point of the line are always kept.
 */
export function sampleRoutePoints(line: unknown, { maxGap = MAX_POINT_INTERVAL_METERS, limit = MAX_ROUTE_PLANNER_POINTS }: { maxGap?: number; limit?: number } = {}): RouteEditResult {
  const source: [number, number][] = Array.isArray(line)
    ? line.filter((point): point is [number, number] => Array.isArray(point) && point.length >= 2 && Number.isFinite(point[0]) && Number.isFinite(point[1]))
    : []
  if (source.length < 2) return { ok: false, reason: 'too-short', points: [] }
  const step = maxGap * FILL_SAFETY
  const result: RoutePoint[] = [{ lat: source[0][0], lng: source[0][1] }]
  let carried = 0
  for (let index = 1; index < source.length; index += 1) {
    const from = { lat: source[index - 1][0], lng: source[index - 1][1] }
    const to = { lat: source[index][0], lng: source[index][1] }
    let segment = distanceMeters(from, to)
    let cursor = from
    // Long run between two vertices: emit evenly spaced waypoints along it.
    while (carried + segment >= step) {
      const need = step - carried
      const ratio = segment === 0 ? 1 : need / segment
      cursor = {
        lat: cursor.lat + (to.lat - cursor.lat) * ratio,
        lng: cursor.lng + (to.lng - cursor.lng) * ratio,
      }
      result.push(cursor)
      if (result.length > limit) return { ok: false, reason: 'too-many', points: [] }
      segment = distanceMeters(cursor, to)
      carried = 0
    }
    carried += segment
  }
  // source.length >= 2 is guaranteed above, so .at(-1) is never undefined here.
  const last: RoutePoint = { lat: (source.at(-1) as [number, number])[0], lng: (source.at(-1) as [number, number])[1] }
  const previous = result.at(-1) as RoutePoint
  if (distanceMeters(previous, last) > 0) {
    if (result.length >= limit) {
      // Replace the tail rather than overflow: the endpoint matters more.
      result[result.length - 1] = last
    } else {
      result.push(last)
    }
  }
  if (result.length < 2) return { ok: false, reason: 'too-short', points: [] }
  return { ok: true, points: result }
}

/**
 * Where a new waypoint belongs in an existing line: the segment it costs the
 * least to detour through. A suggestion from a report is placed this way so it
 * lands on the stretch it is about instead of being appended to the end and
 * dragging the whole line backwards.
 *
 * A tap follows the same rule, and that is also what keeps the destination: the
 * index is never `list.length` once there are two points, so a point placed
 * after the destination is a via point on the way to it. Appending instead made
 * the last tap the goal, so refining the middle of a line threw away the
 * destination the rider had chosen.
 */
export function waypointInsertIndex(points: unknown, point: AnyPoint | null): number {
  const list: RoutePoint[] = Array.isArray(points) ? points.filter(Boolean) : []
  if (!point || list.length < 2) return list.length
  let bestIndex = 1
  let bestCost = Infinity
  for (let index = 1; index < list.length; index += 1) {
    const cost = distanceMeters(list[index - 1], point) + distanceMeters(point, list[index]) - distanceMeters(list[index - 1], list[index])
    if (cost < bestCost) {
      bestCost = cost
      bestIndex = index
    }
  }
  return bestIndex
}

/** Insert one waypoint at the cheapest place, returning a new list. */
export function insertRoutePoint(points: unknown, point: AnyPoint | null): RoutePoint[] {
  const list: RoutePoint[] = Array.isArray(points) ? points.slice() : []
  if (!point) return list
  list.splice(waypointInsertIndex(list, point), 0, point as RoutePoint)
  return list
}

/**
 * Where a map tap belongs in an existing route: the insertion position
 * (0..list.length, ends included) with the least detour cost. The cost is
 * measured on the waypoint polygon, which after expansion is a ≤1km-resolution
 * approximation of the drawn line, so a tap on the middle of the line lands
 * between the neighbours it sits between as a via-point, a tap past the goal
 * appends, and a tap behind the start lands in front of it. Anything clearly
 * away from the line keeps the historical append behaviour, which is why the
 * append position is the tie-breaker: strict `<` only replaces it.
 *
 * `near` narrows the choice to the neighbourhood of one point on the line: a
 * dropped line-handle was grabbed on a specific stretch, and a drop far away
 * still means "bend this stretch", never "append after the goal" — without
 * this, pulling a handle 1km sideways moved the route's goal once and the
 * rider's line twice.
 */
export function tapInsertIndex(points: unknown, point: AnyPoint | null, { near }: { near?: AnyPoint } = {}): number {
  const list: RoutePoint[] = Array.isArray(points) ? points.filter(Boolean) : []
  if (!point || list.length === 0) return 0
  const costAt = (index: number): number => {
    if (index <= 0) return distanceMeters(list[0], point)
    if (index >= list.length) return distanceMeters(list[list.length - 1], point)
    return distanceMeters(list[index - 1], point) + distanceMeters(point, list[index]) - distanceMeters(list[index - 1], list[index])
  }
  if (!near) {
    let bestIndex = list.length
    let bestCost = costAt(list.length)
    const prependCost = costAt(0)
    if (prependCost < bestCost) { bestCost = prependCost; bestIndex = 0 }
    for (let index = 1; index < list.length; index += 1) {
      const cost = costAt(index)
      if (cost < bestCost) { bestCost = cost; bestIndex = index }
    }
    return bestIndex
  }
  // Restricted to the handled stretch: the segment the grab point itself sits
  // on (least detour for the handle's position) is where the drop lands — and
  // it has no ends, because a mid-line handle never means "before the start"
  // or "after the goal".
  let bestSegment = 1
  let bestCost = Infinity
  for (let index = 1; index < list.length; index += 1) {
    const cost = distanceMeters(list[index - 1], near) + distanceMeters(near, list[index]) - distanceMeters(list[index - 1], list[index])
    if (cost < bestCost) { bestCost = cost; bestSegment = index }
  }
  return bestSegment
}

/**
 * Reversing a route turns the goal into the start without a single new
 * request: the waypoint list and its gaps are symmetric, so the reversed list
 * keeps every invariant (≤1km neighbours, ≤50 points) that the original held.
 * This mirrors the "reverse route" button every route planner a cyclist knows
 * (RideWithGPS, Strava, Komoot) carries; riding home is the same line.
 */
export function reverseRoutePoints(points: unknown): RoutePoint[] {
  const list: RoutePoint[] = Array.isArray(points) ? points.filter(Boolean) : []
  return list.slice().reverse()
}

/**
 * Letting go of a dragged mid-route marker pulls a hole into the chain, and that
 * is exactly what the expansion repairs. The 50-point cap decides whether the
 * drag fits: a point pulled so far out that the fillers would overflow the
 * budget is refused (the list and the marker snap back), not truncated.
 */
export function replaceRoutePoint(points: unknown, index: number, point: AnyPoint | null): RouteEditResult {
  const list: RoutePoint[] = Array.isArray(points) ? points.slice() : []
  const at = list[index]
  if (!at || !point || !Number.isFinite((point as LatLng).lat) || !Number.isFinite((point as LatLng).lng)) {
    return { ok: false, reason: 'bad-drop', points: list }
  }
  // The replacement carries no `auto`: dragging a filler is a decision, so the
  // point becomes the user's own waypoint and the router is re-asked about it.
  const placed = point as LatLng
  list[index] = { lat: placed.lat, lng: placed.lng }
  const expanded = expandRoutePoints(list)
  // A refused drag returns the list as it was handed in, marker left in place.
  return expanded.ok ? { ok: true, points: expanded.points } : { ...expanded, points: (points || []) as RoutePoint[] }
}

/**
 * Deleting a waypoint joins its neighbours, which is the one edit that used to
 * be refused outright to keep the 1km rule intact. The expansion repairs that
 * join the same way it repairs a drag, so a delete is accepted and the fillers
 * that bridge the gap replace the point — only a fill that would overflow the
 * 50-point budget is refused, and then the list is left untouched.
 */
export function deleteRoutePoint(points: unknown, index: number): RouteEditResult {
  const list: RoutePoint[] = Array.isArray(points) ? points.slice() : []
  if (!Number.isInteger(index) || index < 0 || index >= list.length) {
    return { ok: false, reason: 'bad-index', points: list }
  }
  const without = list.slice()
  without.splice(index, 1)
  const expanded = expandRoutePoints(without)
  // A refused delete returns the list as it was handed in, point still there.
  return expanded.ok ? { ok: true, points: expanded.points } : { ...expanded, points: list }
}

// A tap this close to a waypoint the user already placed is the same spot,
// not a new decision: at city zoom those are a couple of pixels apart, which
// is exactly how a tap aimed at the line lands on a pin. A near-duplicate
// waypoint pads the list, numbers a point nobody chose, and sends the router
// two coordinates for one crossing.
export const TAP_DUPLICATE_METERS = 30

/**
 * A tap on the map becomes a waypoint at its cheapest place, then the list is
 * re-expanded so the ≤1km invariant holds however far the tap sat from its new
 * neighbours. Refused (over-50-point) taps are reported instead of truncated,
 * and a tap within TAP_DUPLICATE_METERS of an existing waypoint reports
 * 'duplicate' rather than stacking a second point on the first.
 * `near` (a line-handle's grab position) restricts the insertion to the
 * stretch the handle was grabbed on.
 */
export function insertTapIntoRoute(points: unknown, point: AnyPoint | null, { near }: { near?: AnyPoint } = {}): RouteEditResult {
  const list: RoutePoint[] = Array.isArray(points) ? points.slice() : []
  if (!point) return { ok: true, points: list, added: 0 }
  if (list.some((existing) => distanceMeters(existing, point) <= TAP_DUPLICATE_METERS)) {
    return { ok: false, reason: 'duplicate', points: list }
  }
  list.splice(tapInsertIndex(list, point, { near }), 0, { ...(point as LatLng) })
  const expanded = expandRoutePoints(list)
  // A refused placement returns the list as it was handed in, tap not applied.
  // expanded.added is always set on the ok path of expandRoutePoints.
  return expanded.ok
    ? { ok: true, points: expanded.points, added: (expanded.added as number) + 1 }
    : { ...expanded, points: (points || []) as RoutePoint[] }
}

/** Which end of the route a place-search result sets (#64). */
export type RouteEndpointRole = 'start' | 'end'

export interface SetRouteEndpointResult extends RouteEditResult {
  /** Whether the endpoint was appended to the user's points or replaced one. */
  changed?: 'added' | 'replaced'
}

/**
 * Set the route's start or destination from a named place (#64), keeping the
 * semantics of a tap: with no user point yet a start is added in front, with
 * one or more the first user point is replaced in place (via points and the
 * destination keep their positions); a destination needs an existing start,
 * and with two or more user points the last one is replaced. The result goes
 * through the same auto-filler expansion and the same 50-point cap as a tap,
 * and a point within TAP_DUPLICATE_METERS of another waypoint (the one being
 * replaced excluded) is a duplicate, not a new endpoint. A refused set returns
 * the list untouched, so the drawn route is never disturbed by a bad search.
 */
export function setRouteEndpoint(points: unknown, role: RouteEndpointRole, point: AnyPoint | null): SetRouteEndpointResult {
  const list: RoutePoint[] = Array.isArray(points) ? points.filter(Boolean) : []
  const placed = point as LatLng | null
  if (!placed || !Number.isFinite(placed.lat) || !Number.isFinite(placed.lng)) {
    return { ok: false, reason: 'bad-point' as RouteEditReason, points: list }
  }
  const target = { lat: placed.lat, lng: placed.lng }
  const userIndexes = list.reduce<number[]>((acc, entry, index) => (entry.auto ? acc : [...acc, index]), [])
  if (role === 'end' && userIndexes.length === 0) {
    // There is no start to end at: the sheet disables this field, and the pure
    // function refuses it too so the rule cannot be bypassed by a caller.
    return { ok: false, reason: 'no-start' as RouteEditReason, points: list }
  }
  // A start is added only when no user point exists at all; a destination is
  // added when just the start does — replacing the only user point would turn
  // the destination field into a second start field.
  const isAdd = role === 'start' ? userIndexes.length === 0 : userIndexes.length < 2
  const replaceIndex = role === 'start' ? userIndexes[0] : userIndexes[userIndexes.length - 1]
  if (list.some((entry, index) => (isAdd || index !== replaceIndex) && distanceMeters(entry, target) <= TAP_DUPLICATE_METERS)) {
    return { ok: false, reason: 'duplicate', points: list }
  }
  const next = list.slice()
  if (isAdd) next.splice(role === 'start' ? 0 : next.length, 0, target)
  else next[replaceIndex as number] = target
  const expanded = expandRoutePoints(next)
  if (!expanded.ok) return { ...expanded, points: list }
  return { ok: true, points: expanded.points, added: expanded.added, changed: isAdd ? 'added' : 'replaced' }
}

/** How the search sheet reports the outcome of a "route from/to here" action (#77). */
export type SearchEndpointNotice = 'set' | 'no-start' | 'duplicate' | 'too-many' | 'bad-point'

export interface SearchEndpointResult extends SetRouteEndpointResult {
  notice: SearchEndpointNotice
  /** The place name, carried so the caller can name it in its notice (#64's wording). */
  name?: string
}

/**
 * A place-search result handed straight to the route planner (#77). This is
 * exactly `setRouteEndpoint` — no parallel endpoint logic — plus a notice
 * classification so the caller can map the refusal to the same messages the
 * planner's own fields produce: 'no-start' is the disabled destination
 * field's wording, 'duplicate' the tap-duplicate message, 'too-many' the
 * 50-point cap message. The search result's name rides along for the
 * 「出発地点を{name}にしました」 notice, the same way the planner's place fields
 * carry it; RoutePoint itself has no name field, so the name never enters the
 * waypoint list.
 */
export function routeEndpointFromSearch(points: unknown, role: RouteEndpointRole, result: (AnyPoint & { name?: string }) | null): SearchEndpointResult {
  const outcome = setRouteEndpoint(points, role, result)
  const notice: SearchEndpointNotice = outcome.ok ? 'set' : (outcome.reason as SearchEndpointNotice)
  return { ...outcome, notice, name: result?.name }
}

export interface PendingDestinationResult {
  /** The list to keep: the appended route on success, the input unchanged on refusal. */
  points: RoutePoint[]
  /** null when nothing was pending; otherwise the endpoint outcome of the append. */
  appended: SearchEndpointResult | null
}

/**
 * Append a destination that was picked from the search sheet before any start
 * existed (#77), once a start is in the list. This is routeEndpointFromSearch
 * with role 'end' — the same 30m duplicate, 50-point cap and filler-expansion
 * rules as every other endpoint — so a pending destination never bypasses them.
 * A refusal returns `points` equal to the input, which is what lets the caller
 * keep the pending destination and let the rider pick the start again.
 */
export function appendPendingDestination(points: unknown, pending: (AnyPoint & { name?: string }) | null): PendingDestinationResult {
  const list: RoutePoint[] = Array.isArray(points) ? points.filter(Boolean) : []
  if (!pending) return { points: list, appended: null }
  const appended = routeEndpointFromSearch(list, 'end', pending)
  return { points: appended.ok ? appended.points : list, appended }
}
