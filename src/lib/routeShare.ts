import { canAddRoutePoint } from './routeLimits.ts'
import { ja, translate } from './i18n.ts'
import type { RoutePoint } from './types.ts'

const COORD_PRECISION = 5

// Route sharing via URL: the waypoint list is the whole state, so a link
// carries the route without any server storage. Snapped geometry is
// re-derived on open, which keeps links short and never stale.
//
// Every message is a RangeError carrying visitor-facing text; `language`
// follows the app's switch, and defaults to Japanese for the node:test callers.

function message(key: string, language: string): string {
  return language === 'ja' ? ja(key) : translate(key, {}, language)
}

export function encodeRoutePoints(points: RoutePoint[], language: string = 'ja'): string {
  if (!Array.isArray(points) || points.length < 2) throw new RangeError(message('share.noPoints', language))
  return points
    .map((point) => {
      const lat = Number(point?.lat)
      const lng = Number(point?.lng)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new RangeError(message('share.noPoints', language))
      return `${lat.toFixed(COORD_PRECISION)},${lng.toFixed(COORD_PRECISION)}`
    })
    .join(';')
}

// Every rejection here is a problem with the link the visitor was handed, so
// it is a RangeError and the caller may show the message: opening a broken
// share link used to look identical to opening a link with no route at all.
export function decodeRouteParam(raw: unknown, language: string = 'ja'): RoutePoint[] {
  const bad = message('share.badLink', language)
  if (typeof raw !== 'string' || !raw) throw new RangeError(bad)
  const pairs = raw.split(';')
  if (pairs.length < 2 || pairs.length > 50) throw new RangeError(bad)
  const points: RoutePoint[] = []
  for (const pair of pairs) {
    const [latRaw, lngRaw] = pair.split(',')
    const lat = Number(latRaw)
    const lng = Number(lngRaw)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new RangeError(bad)
    }
    points.push({ lat, lng })
  }
  // Walk the planner's own gate so a shared link can never open a list the
  // planner itself could not reach (over-1km gaps, stranded state).
  const accepted: RoutePoint[] = []
  for (const point of points) {
    if (!canAddRoutePoint(accepted, point).ok) throw new RangeError(message('share.spacing', language))
    accepted.push(point)
  }
  return accepted
}

export function buildShareUrl(points: RoutePoint[], base: string, language: string = 'ja'): string {
  const clean = String(base || '').split('?')[0].split('#')[0]
  return `${clean}?route=${encodeRoutePoints(points, language)}`
}
