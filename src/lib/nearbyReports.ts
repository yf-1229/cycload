import { distanceMeters } from './distance.ts'
import type { AnyPoint, Report } from './types.ts'

// The "nearby reports" list answers one question: what is within an easy ride
// of here? It reads the reports the map already fetched, so opening it never
// costs a request, and the radius is a filter, not a new search box.
export const NEARBY_RADIUS_METERS = 1200
export const NEARBY_LIMIT = 10

// Information reports carry no difficulty. They sort after every road report
// rather than being dropped: a parking spot ahead is exactly what the list is
// for, but "how bad is the road" is the ordering the rider asked about.
function severity(report: Report): number {
  if (report.report_type === 'information') return -1
  const value = Number(report.average_difficulty ?? report.difficulty)
  return Number.isFinite(value) ? Math.max(0, Math.min(4, Math.round(value))) : 0
}

function createdTime(report: Report): number {
  const time = Date.parse(report.created_at as string)
  return Number.isFinite(time) ? time : 0
}

/** The single closest report to `origin` among `reports`, with its distance, or null.
 * Unlike nearbyReports this ignores the radius: when nothing is within it, the
 * nearest fetched report is still the next best thing to show. Malformed points
 * are dropped and information reports compete on distance alone, exactly as in
 * nearbyReports. */
export function nearestReport(reports: Report[], origin: AnyPoint | null | undefined): { report: Report; distance: number } | null {
  if (!origin) return null
  let nearest: { report: Report; distance: number } | null = null
  for (const report of reports) {
    const lat = Number(report.start_lat ?? report.lat)
    const lng = Number(report.start_lng ?? report.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const distance = distanceMeters(origin, { lat, lng })
    if (!nearest || distance < nearest.distance) nearest = { report, distance }
  }
  return nearest
}

/** Reports within `radius` metres of `origin`, worst first, newest next. */
export function nearbyReports(reports: Report[], origin: AnyPoint | null | undefined, { radius = NEARBY_RADIUS_METERS, limit = NEARBY_LIMIT }: { radius?: number; limit?: number } = {}): { report: Report; distance: number }[] {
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
    .filter((item): item is { report: Report; distance: number } => item !== null)
    .sort((a, b) => severity(b.report) - severity(a.report) || createdTime(b.report) - createdTime(a.report))
    .slice(0, limit)
}
