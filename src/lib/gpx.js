import { MAX_ROUTE_PLANNER_POINTS, distanceMeters, pathDistanceMeters } from './distance.js'

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character])
}

function validPoint(point) {
  const lat = Number(point?.[0])
  const lng = Number(point?.[1])
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
}

export function routeToGpx(points, name = 'Cycload route') {
  if (!Array.isArray(points) || points.length < 2 || !points.every(validPoint)) throw new TypeError('GPXにできるルート座標がありません')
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

export function parseGpxPoints(text) {
  if (typeof text !== 'string' || !text.includes('<gpx')) throw new Error('GPXファイルとして読み込めませんでした')
  const points = []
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
      points.push([lat, lng])
    }
    if (points.length > 0) break
  }
  if (points.length < 2) throw new Error('GPXの中に読み込める点がありませんでした')
  return points
}

// Thin a dense imported track down to planner waypoints: walk the track by
// distance and emit evenly spaced points so no two neighbours exceed 1km.
// A track longer than 49 segments of 1km cannot fit the planner's 50-point
// cap and is refused instead of silently degrading the route.
export function decimateToPlannerPoints(points) {
  if (!Array.isArray(points) || points.length < 2) throw new Error('GPXの中に読み込める点がありませんでした')
  const cleaned = points.filter((point, index) => index === 0 || distanceMeters(points[index - 1], point) > 0)
  if (cleaned.length < 2) throw new Error('GPXの中に読み込める点がありませんでした')
  const total = pathDistanceMeters(cleaned)
  const segments = MAX_ROUTE_PLANNER_POINTS - 1
  if (!(total > 0) || total / segments > 1000) throw new Error('ルートが長すぎます。50点・1km間隔に収まる範囲で読み込んでください')
  const step = total / segments
  const result = [cleaned[0]]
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
  if (result.length < 2) return [cleaned[0], cleaned.at(-1)]
  result[result.length - 1] = cleaned.at(-1)
  return result.map(([lat, lng]) => ({ lat, lng }))
}
