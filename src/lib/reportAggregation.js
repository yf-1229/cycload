import { getUsageLabel } from './roadGeometry.js'

const RECENT_DAYS = 30
const SIGNIFICANT_CHANGE_THRESHOLD = 3
const MIN_RECENT_REPORTS = 2
const COORD_PRECISION = 5

function roundCoord(value) {
  return Number(value).toFixed(COORD_PRECISION)
}

function parseReportDate(value) {
  const date = value ? new Date(value) : null
  const time = date?.getTime()
  return Number.isFinite(time) ? time : 0
}

function average(values) {
  if (!values.length) return 0
  const total = values.reduce((sum, value) => sum + value, 0)
  return total / values.length
}

function reportKey(report) {
  const startLat = Number(report.start_lat ?? report.lat)
  const startLng = Number(report.start_lng ?? report.lng)
  const endLat = Number(report.end_lat ?? startLat)
  const endLng = Number(report.end_lng ?? startLng)
  return [
    roundCoord(startLat),
    roundCoord(startLng),
    roundCoord(endLat),
    roundCoord(endLng),
  ].join(':')
}

export function aggregateReports(reports) {
  const groups = new Map()
  const now = Date.now()
  const cutoff = now - RECENT_DAYS * 24 * 60 * 60 * 1000
  const toMarkUnused = []

  const informationReports = reports.filter((report) => report.report_type === 'information')
  for (const report of reports.filter((item) => item.report_type !== 'information')) {
    const key = reportKey(report)
    const group = groups.get(key) ?? []
    group.push(report)
    groups.set(key, group)
  }

  const aggregatedReports = []

  for (const group of groups.values()) {
    const activeReports = group.filter((report) => getUsageLabel(report) !== 'unused')
    if (!activeReports.length) continue

    const sorted = activeReports.slice().sort((a, b) => parseReportDate(b.created_at) - parseReportDate(a.created_at))
    const recentReports = sorted.filter((report) => parseReportDate(report.created_at) >= cutoff)
    const recentSelection = recentReports.length
      ? recentReports
      : sorted.slice(0, Math.min(sorted.length, MIN_RECENT_REPORTS))

    const overallAvg = average(sorted.map((report) => Number(report.difficulty)))
    const recentAvg = average(recentSelection.map((report) => Number(report.difficulty)))

    let effectiveReports = sorted
    let discardedReports = []

    if (
      recentSelection.length >= MIN_RECENT_REPORTS &&
      Math.abs(recentAvg - overallAvg) >= SIGNIFICANT_CHANGE_THRESHOLD
    ) {
      const recentIds = new Set(recentSelection.map((report) => report.id))
      discardedReports = sorted.filter((report) => !recentIds.has(report.id))
      effectiveReports = recentSelection
      toMarkUnused.push(
        ...discardedReports.filter((report) => getUsageLabel(report) !== 'unused')
      )
    }

    const displayAvg = average(effectiveReports.map((report) => Number(report.difficulty)))
    const roundedAvg = Number(displayAvg.toFixed(1))
    const roundedRecent = recentSelection.length ? Number(recentAvg.toFixed(1)) : null
    const representative = effectiveReports[0]

    aggregatedReports.push({
      ...representative,
      id: `agg-${reportKey(representative)}`,
      difficulty: roundedAvg,
      average_difficulty: roundedAvg,
      recent_average: roundedRecent,
      reports_count: sorted.length,
      recent_count: recentSelection.length,
      discarded_count: discardedReports.length,
      is_aggregated: sorted.length > 1,
      source_reports: sorted,
    })
  }

  return {
    aggregatedReports: [...informationReports, ...aggregatedReports],
    reportsToMarkUnused: toMarkUnused,
  }
}
