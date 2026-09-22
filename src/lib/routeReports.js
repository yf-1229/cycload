import { getReports } from './storage.js'

// 500m is the write limit; keep a little extra room for latitude conversion at the bbox edge.
const ROAD_REPORT_MARGIN_METERS = 550
const METERS_PER_LATITUDE_DEGREE = 111320

function validPoint(point) {
  const lat = Number(point?.[0])
  const lng = Number(point?.[1])
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
}

export function routeReportBounds(routes, marginMeters = ROAD_REPORT_MARGIN_METERS) {
  const points = routes.flatMap((route) => route?.points || []).filter(validPoint)
  if (!points.length) throw new TypeError('ルート座標が正しくありません')

  const lats = points.map(([lat]) => Number(lat))
  const lngs = points.map(([, lng]) => Number(lng))
  const south = Math.min(...lats)
  const north = Math.max(...lats)
  const west = Math.min(...lngs)
  const east = Math.max(...lngs)
  const latitudeMargin = marginMeters / METERS_PER_LATITUDE_DEGREE
  const longitudeMargin = marginMeters / (METERS_PER_LATITUDE_DEGREE * Math.max(.01, Math.cos(((south + north) / 2) * Math.PI / 180)))

  return {
    south: Math.max(-90, south - latitudeMargin),
    west: Math.max(-180, west - longitudeMargin),
    north: Math.min(90, north + latitudeMargin),
    east: Math.min(180, east + longitudeMargin),
  }
}

export async function fetchRouteReports(routes) {
  const bounds = routeReportBounds(routes)
  const reports = []
  const ids = new Set()
  const cursors = new Set()
  let cursor = null

  do {
    const page = await getReports({ bounds, cursor })
    for (const report of page.reports || []) {
      if (report?.id && !ids.has(report.id)) {
        ids.add(report.id)
        reports.push(report)
      }
    }
    cursor = page.next_cursor || null
    if (cursor && cursors.has(cursor)) break
    if (cursor) cursors.add(cursor)
  } while (cursor)

  return reports
}
