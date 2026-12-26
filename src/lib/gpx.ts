import { MAX_ROUTE_PLANNER_POINTS, distanceMeters, pathDistanceMeters } from './distance.ts'
import { ja, translate } from './i18n.ts'
import type { LatLng, LatLngTuple, TrackPoint } from './types.ts'

function message(key: string, language: string): string {
  return language === 'ja' ? ja(key) : translate(key, {}, language)
}

const XML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }

function escapeXml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => XML_ENTITIES[character])
}

function validPoint(point: unknown): boolean {
  const pair = point as (unknown[] | null | undefined)
  const lat = Number(pair?.[0])
  const lng = Number(pair?.[1])
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
}

export function routeToGpx(points: LatLngTuple[], name: string = 'Cycload route', language: string = 'ja'): string {
  if (!Array.isArray(points) || points.length < 2 || !points.every(validPoint)) throw new TypeError(message('gpx.noRoute', language))
  const trackPoints = points.map(([lat, lng]) => `      <trkpt lat="${Number(lat)}" lon="${Number(lng)}"></trkpt>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1" creator="Cycload">
  <trk>
    <name>${escapeXml(name)}</name>
    <trkseg>
${trackPoints}
    </trkseg>
  </trk>
</gpx>`
}

// Read trkpt/rtept/wpt coordinates out of an imported GPX file. Regex-based
// on purpose: node tests have no DOMParser, and attribute order varies by
// exporter, so both lat-first and lon-first forms are accepted.
const GPX_POINT_PATTERNS = [
  /<(?:trkpt|rtept|wpt)\b[^>]*?lat="([^"]+)"[^>]*?lon="([^"]+)"[^>]*?\/?>/g,
  /<(?:trkpt|rtept|wpt)\b[^>]*?lon="([^"]+)"[^>]*?lat="([^"]+)"[^>]*?\/?>/g,
]

export function parseGpxPoints(text: string, language: string = 'ja'): LatLngTuple[] {
  if (typeof text !== 'string' || !text.includes('<gpx')) throw new Error(message('gpx.notGpx', language))
  const points: LatLngTuple[] = []
  const seen = new Set()
  for (const [index, pattern] of GPX_POINT_PATTERNS.entries()) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(text)) !== null) {
      // Second pattern captures lon-first, so swap back to lat-first order.
      const [latRaw, lngRaw] = index === 0 ? [match[1], match[2]] : [match[2], match[1]]
      const lat = Number(latRaw)
      const lng = Number(lngRaw)
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue
      const key = `${lat},${lng}`
      if (seen.has(key)) continue
      seen.add(key)
      points.push([lat, lng] as LatLngTuple)
    }
    if (points.length > 0) break
  }
  if (points.length < 2) throw new Error(message('gpx.noPoints', language))
  return points
}

// Read trkpt/rtept/wpt coordinates together with their optional <time> child,
// for ride logs where speed has to be derived from timestamps. `time` is epoch
// milliseconds, or null when the point carries no usable <time> — callers that
// need speed (ride-log candidate extraction) drop those points. Regex-based on
// purpose, same as parseGpxPoints: node tests have no DOMParser and exporters
// vary attribute order and whether points are self-closing.
const GPX_TRACK_ELEMENT = /<(?:trkpt|rtept|wpt)\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:trkpt|rtept|wpt)>)/g
const GPX_TIME_PATTERN = /<time\b[^>]*>([^<]+)<\/time>/

function parseTrackPointTime(element: string): number | null {
  const match = GPX_TIME_PATTERN.exec(element)
  if (!match) return null
  const time = Date.parse(match[1].trim())
  return Number.isFinite(time) ? time : null
}

export function parseGpxTrackPoints(text: string, language = 'ja'): TrackPoint[] {
  if (typeof text !== 'string' || !text.includes('<gpx')) throw new Error(message('gpx.notGpx', language))
  GPX_TRACK_ELEMENT.lastIndex = 0
  const points: TrackPoint[] = []
  const seen = new Set()
  let match
  while ((match = GPX_TRACK_ELEMENT.exec(text)) !== null) {
    const element = match[0]
    const openingTag = element.slice(0, element.indexOf('>') + 1)
    const latMatch = /\blat="([^"]+)"/.exec(openingTag)
    const lngMatch = /\blon="([^"]+)"/.exec(openingTag)
    if (!latMatch || !lngMatch) continue
    const lat = Number(latMatch[1])
    const lng = Number(lngMatch[1])
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue
    const time = parseTrackPointTime(element)
    // Same coordinates at different times are kept: a standstill is exactly
    // repeated positions with advancing timestamps.
    const key = `${lat},${lng},${time ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    points.push({ lat, lng, time })
  }
  if (points.length < 2) throw new Error(message('gpx.noPoints', language))
  return points
}

// Thin a dense imported track down to planner waypoints: walk the track by
// distance and emit evenly spaced points so no two neighbours exceed 1km.
// A track longer than 49 segments of 1km cannot fit the planner's 50-point
// cap and is refused instead of silently degrading the route.
export function decimateToPlannerPoints(points: LatLngTuple[], language: string = 'ja'): (LatLngTuple | LatLng)[] {
  if (!Array.isArray(points) || points.length < 2) throw new Error(message('gpx.noPoints', language))
  const cleaned = points.filter((point, index) => index === 0 || distanceMeters(points[index - 1], point) > 0)
  const result: LatLngTuple[] = [cleaned[0]]
  if (cleaned.length < 2) throw new Error(message('gpx.noPoints', language))
  const total = pathDistanceMeters(cleaned)
  const segments = MAX_ROUTE_PLANNER_POINTS - 1
  if (!(total > 0) || total / segments > 1000) throw new Error(message('gpx.tooLong', language))
  const step = total / segments
  let carried = 0
  for (let index = 1; index < cleaned.length; index++) {
    let from = cleaned[index - 1]
    let remaining = distanceMeters(from, cleaned[index])
    while (carried + remaining >= step * result.length && result.length < MAX_ROUTE_PLANNER_POINTS) {
      const need = step * result.length - carried
      const ratio = remaining === 0 ? 0 : need / remaining
      from = [from[0] + (cleaned[index][0] - from[0]) * ratio, from[1] + (cleaned[index][1] - from[1]) * ratio]
      result.push(from)
      remaining = distanceMeters(from, cleaned[index])
    }
    carried += distanceMeters(cleaned[index - 1], cleaned[index])
  }
  // cleaned.length >= 2 is guaranteed above, so .at(-1) is never undefined here.
  if (result.length < 2) return [cleaned[0], cleaned.at(-1) as LatLngTuple]
  result[result.length - 1] = cleaned.at(-1) as LatLngTuple
  return result.map(([lat, lng]) => ({ lat, lng }))
}
