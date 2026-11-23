import { distanceMeters } from './distance.js'

// The "nearby reports" list answers one question: what is within an easy ride
// of here? It reads the reports the map already fetched, so opening it never
// costs a request, and the radius is a filter, not a new search box.
export const NEARBY_RADIUS_METERS = 1200
export const NEARBY_LIMIT = 10

// Information reports carry no difficulty. They sort after every road report
// rather than being dropped: a parking spot ahead is exactly what the list is
// for, but "how bad is the road" is the ordering the rider asked about.
function severity(report) {
  if (report.report_type === 'information') return -1
  const value = Number(report.average_difficulty ?? report.difficulty)
  return Number.isFinite(value) ? Math.max(0, Math.min(4, Math.round(value))) : 0
}

function createdTime(report) {
  const time = Date.parse(report.created_at)
  return Number.isFinite(time) ? time : 0
}

/** Reports within `radius` metres of `origin`, worst first, newest next. */
export function nearbyReports(reports, origin, { radius = NEARBY_RADIUS_METERS, limit = NEARBY_LIMIT } = {}) {
  if (!origin) return []
  return reports
    .map((report) => {
      const lat = Number(report.start_lat ?? report.lat)
      const lng = Number(report.start_lng ?? report.lng)
      // A malformed point cannot be placed on a map or measured, so it has no
      // distance and must not be listed as if it were nearby.
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
      const distance = distanceMeters(origin, { lat, lng })
      return distance <= radius ? { report, distance } : null
    })
    .filter(Boolean)
    .sort((a, b) => severity(b.report) - severity(a.report) || createdTime(b.report) - createdTime(a.report))
    .slice(0, limit)
}
