import { encodeRoutePoints } from './routeShare.ts'
import type { KeyValueStorage, RoutePoint } from './types.ts'

/** One stored recent route: waypoints plus the time it was saved. */
export interface RecentRoute {
  points: RoutePoint[]
  createdAt: string
}

// The rider's own last three routes, on this device only. Stored as a JSON
// array of waypoints plus a timestamp — never the share link string, never a
// name, never a track. Storage can throw (private mode, blocked partition) and
// every failure here is reported to the caller instead of thrown, because a
// route that cannot be saved must still be usable.
export const RECENT_ROUTES_KEY = 'cycload_recent_routes'
export const MAX_RECENT_ROUTES = 3

function defaultStorage() {
  try { return globalThis.localStorage } catch { return null }
}

// Same 5-decimal precision as the share link: a 50-point route is ~1.5KB, so
// three of them stay inside a few KB.
function cleanPoints(points: unknown): RoutePoint[] {
  if (!Array.isArray(points) || points.length < 2) return []
  const clean = []
  for (const point of points) {
    const lat = Number(point?.lat)
    const lng = Number(point?.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return []
    clean.push({ lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) })
  }
  return clean
}

export function readRecentRoutes(storage?: KeyValueStorage | null): RecentRoute[] {
  const store = storage ?? defaultStorage()
  if (!store) return []
  let raw
  try { raw = store.getItem(RECENT_ROUTES_KEY) } catch { return [] }
  if (!raw) return []
  let parsed
  try { parsed = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(parsed)) return []
  const seen = new Set<string>()
  const routes: RecentRoute[] = []
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue
    const points = cleanPoints(entry.points)
    if (points.length < 2) continue
    if (!Number.isFinite(Date.parse(entry.createdAt))) continue
    const key = encodeRoutePoints(points)
    if (seen.has(key)) continue
    seen.add(key)
    routes.push({ points, createdAt: entry.createdAt })
    if (routes.length === MAX_RECENT_ROUTES) break
  }
  return routes
}

function writeRecentRoutes(store: KeyValueStorage | null, routes: RecentRoute[]): boolean {
  if (!store) return false
  try { store.setItem(RECENT_ROUTES_KEY, JSON.stringify(routes)); return true } catch { return false }
}

export function saveRecentRoute(points: unknown, options: { storage?: KeyValueStorage | null; createdAt?: string } = {}): { ok: boolean; routes: RecentRoute[] } {
  const store = options.storage ?? defaultStorage()
  const current = readRecentRoutes(store)
  const clean = cleanPoints(points)
  // The finish button already requires two points; anything else is not a
  // route worth storing, and there is nothing for the user to do about it.
  if (clean.length < 2) return { ok: true, routes: current }
  const createdAt = options.createdAt ?? new Date().toISOString()
  const key = encodeRoutePoints(clean)
  // Saving the same waypoints again is the same commute, not a new entry: it
  // moves to the front with the new time instead of filling the three slots
  // with the route the rider took yesterday.
  const next = [
    { points: clean, createdAt },
    ...current.filter((entry) => encodeRoutePoints(entry.points) !== key),
  ].slice(0, MAX_RECENT_ROUTES)
  return { ok: writeRecentRoutes(store, next), routes: next }
}

export function removeRecentRoute(createdAt: string, options: { storage?: KeyValueStorage | null } = {}): { ok: boolean; routes: RecentRoute[] } {
  const store = options.storage ?? defaultStorage()
  const next = readRecentRoutes(store).filter((entry) => entry.createdAt !== createdAt)
  return { ok: writeRecentRoutes(store, next), routes: next }
}

export function clearRecentRoutes(options: { storage?: KeyValueStorage | null } = {}): { ok: boolean; routes: RecentRoute[] } {
  const store = options.storage ?? defaultStorage()
  return { ok: writeRecentRoutes(store, []), routes: [] }
}
