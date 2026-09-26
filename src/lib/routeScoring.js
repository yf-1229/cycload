import { distanceMeters, pathDistanceMeters } from './distance.js'
import { aggregateReports, ROAD_CELL_DEGREES, roadCellKey, roadCells } from './reportAggregation.js'
import { getRoadPoints, getUsageLabel } from './roadGeometry.js'

export const DIFFICULTY_PENALTIES = [0, .3, 2, 8, Infinity]
const SHOPPING_HAZARDS = new Set(['rough_surface', 'bump', 'gravel', 'steep', 'narrow'])

function validPoints(raw) {
  if (!Array.isArray(raw) || raw.length < 2) return null
  const points = raw.map((point) => [Number(point?.[0]), Number(point?.[1])])
  return points.every(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180)
    ? points
    : null
}

function geometryPoints(report) {
  return validPoints(getRoadPoints(report))
}

function routeCellLengths(points) {
  const lengths = new Map()
  // ponytail: ~5m grid is enough for MVP; use buffered segment intersections if false matches become measurable.
  for (let index = 1; index < points.length; index++) {
    const start = points[index - 1]
    const end = points[index]
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(end[0] - start[0]), Math.abs(end[1] - start[1])) / ROAD_CELL_DEGREES))
    const metersPerStep = distanceMeters(start, end) / steps
    for (let step = 0; step < steps; step++) {
      const ratio = (step + .5) / steps
      const cell = roadCellKey(start[0] + (end[0] - start[0]) * ratio, start[1] + (end[1] - start[1]) * ratio)
      lengths.set(cell, (lengths.get(cell) || 0) + metersPerStep)
    }
  }
  return lengths
}

function difficultyOf(report) {
  const difficulty = Number(report?.difficulty)
  return Number.isInteger(difficulty) && difficulty >= 0 && difficulty <= 4 ? difficulty : null
}

export function scoreRoute(route, reports = [], profile = 'standard') {
  const points = validPoints(route?.points)
  if (!points) throw new TypeError('ルート座標が正しくありません')

  const cellLengths = routeCellLengths(points)
  const risks = new Map()
  let matchedReports = 0

  for (const report of reports) {
    if (report?.report_type !== 'road' || getUsageLabel(report) === 'unused') continue
    const reportPoints = geometryPoints(report)
    const difficulty = difficultyOf(report)
    if (!reportPoints || difficulty == null) continue

    const matchingCells = [...roadCells({ road_geometry: reportPoints })].filter((cell) => cellLengths.has(cell))
    const overlapMeters = matchingCells.reduce((total, cell) => total + cellLengths.get(cell), 0)
    const reportMeters = pathDistanceMeters(reportPoints)
    // ponytail: a 10m grid overlap rejects simple crossings; use buffered segments if false matches become measurable.
    if (!reportMeters || overlapMeters < Math.min(10, reportMeters / 2)) continue
    matchedReports++
    const confidence = Number(report.confirmation_count) >= 3 ? 1 : .5
    const shoppingMultiplier = profile === 'shopping' ? (SHOPPING_HAZARDS.has(report.category) ? 6 : 2) : 1
    const cost = DIFFICULTY_PENALTIES[difficulty] * confidence * shoppingMultiplier
    for (const cell of matchingCells) {
      const current = risks.get(cell)
      if (!current || cost > current.cost) risks.set(cell, { cost, difficulty, meters: cellLengths.get(cell) })
    }
  }

  const affectedMeters = Array(5).fill(0)
  let riskPenalty = 0
  let blocked = false
  for (const risk of risks.values()) {
    affectedMeters[risk.difficulty] += risk.meters
    if (risk.difficulty === 4) blocked = true
    else riskPenalty += risk.meters * risk.cost
  }

  const distance = Number.isFinite(Number(route.distance)) ? Number(route.distance) : pathDistanceMeters(points)
  return {
    ...route,
    distance,
    score: blocked ? Infinity : distance + riskPenalty,
    riskPenalty,
    blocked,
    affectedMeters,
    matchedReports,
  }
}

export function rankRouteCandidates(routes, reports = [], profile = 'standard') {
  const { effectiveReports } = aggregateReports(reports)
  return routes.map((route) => scoreRoute(route, effectiveReports, profile))
    .sort((a, b) => Number(a.blocked) - Number(b.blocked) || a.score - b.score || a.distance - b.distance)
}
