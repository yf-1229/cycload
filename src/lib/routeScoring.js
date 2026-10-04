import { roadsOverlap } from './reportAggregation.js'
import { distanceLabel } from './routeLimits.js'
import { pathDistanceMeters } from './distance.js'

export const ROUTE_PREFERENCES = [
  { value: 'recommended', label: 'おすすめ', description: '報告回避と距離のバランス' },
  { value: 'arterial', label: '大通り優先', description: '分かりやすい道を優先' },
  { value: 'quiet', label: '裏道・静か優先', description: '大通りを避ける' },
]

// Difficulty weights for route scoring: 注意(1)は軽い注意、避けたい(2)以上が
// 本格的なペナルティ、通れない(4)は選好に関わらず最下位にする veto とする。
// 情報レポート（駐輪場など）は走行の妨げにならないので数えない。
const DIFFICULTY_WEIGHTS = { 0: 0, 1: 1, 2: 10, 3: 30, 4: 100 }

/**
 * Estimate the arterial share from OSRM steps: distance on ref-bearing steps
 * (national/prefectural route numbers like "2", "246") over total step
 * distance. Measured steps carry { ref, name, distance }; a missing or empty
 * ref means a local street. Returns null when steps carry no usable distance,
 * so the caller can say "不明" instead of inventing 0%.
 */
export function arterialRatioFromSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return null
  let arterial = 0
  let total = 0
  for (const step of steps) {
    const distance = Number(step?.distance)
    if (!Number.isFinite(distance) || distance <= 0) continue
    total += distance
    const ref = typeof step?.ref === 'string' ? step.ref.trim() : ''
    if (ref) arterial += distance
  }
  if (total <= 0) return null
  return arterial / total
}

export function arterialLabel(ratio) {
  if (ratio == null || !Number.isFinite(ratio)) return '不明'
  return `${Math.round(ratio * 100)}%`
}

function candidateAsReport(candidatePoints) {
  return { road_geometry: { points: candidatePoints } }
}

/**
 * Count Cycload road reports overlapping a candidate line. Uses the same cell
 * overlap the map aggregation uses, so "重なっている" means the same thing in
 * both places. Information reports are skipped: a water/toilet marker on the
 * line is not a reason to avoid it.
 */
export function overlappingRoadReports(candidatePoints, reports) {
  if (!Array.isArray(candidatePoints) || candidatePoints.length < 2) return []
  if (!Array.isArray(reports) || reports.length === 0) return []
  const candidate = candidateAsReport(candidatePoints)
  return reports.filter((report) => {
    if (report?.report_type === 'information') return false
    const difficulty = Math.max(0, Math.min(4, Math.round(Number(report?.difficulty) || 0)))
    if (!(difficulty >= 1)) return false
    try {
      return roadsOverlap(candidate, report)
    } catch {
      return false
    }
  })
}

export function scoreCandidate(candidate, reports = []) {
  const overlaps = overlappingRoadReports(candidate?.points, reports)
  let penalty = 0
  let closedCount = 0
  let avoidCount = 0
  for (const report of overlaps) {
    const difficulty = Math.max(0, Math.min(4, Math.round(Number(report?.difficulty) || 0)))
    penalty += DIFFICULTY_WEIGHTS[difficulty] ?? 0
    if (difficulty >= 2) avoidCount++
    if (difficulty >= 4) closedCount++
  }
  const arterialRatio = arterialRatioFromSteps(candidate?.steps)
  const distance = Number.isFinite(candidate?.distance)
    ? candidate.distance
    : pathDistanceMeters(candidate?.points || [])
  return {
    ...candidate,
    arterialRatio,
    overlaps,
    avoidCount,
    closedCount,
    penalty,
    distance,
    hasClosedOverlap: closedCount > 0,
  }
}

function reasonFor(scored, index) {
  const parts = []
  if (scored.hasClosedOverlap) {
    parts.push(`「通れない」報告${scored.closedCount}件と重なります`)
  } else if (scored.avoidCount > 0) {
    parts.push(`走りにくさ報告${scored.avoidCount}件と重なります`)
  } else {
    parts.push('走りにくさ報告との重なりなし')
  }
  parts.push(`大通り率${arterialLabel(scored.arterialRatio)}`)
  parts.push(`距離${distanceLabel(scored.distance)}`)
  const prefix = index === 0 ? 'おすすめ: ' : ''
  return prefix + parts.join('・')
}

/**
 * Rank scored candidates by the user's preference. Safety vetoes first: any
 * line overlapping a 通れない report sorts last no matter the preference.
 * After that: おすすめ sorts by (penalty, distance), 大通り優先 by
 * (arterial desc, penalty, distance), 裏道優先 by (arterial asc, penalty,
 * distance). Unknown arterial ratios sort as neutral (0.5) so a missing steps
 * payload can neither win nor lose on that axis.
 */
export function rankCandidates(candidates, reports = [], preference = 'recommended') {
  const scored = (Array.isArray(candidates) ? candidates : []).map((candidate) => scoreCandidate(candidate, reports))
  const arterialOrNeutral = (value) => (value == null || !Number.isFinite(value) ? 0.5 : value)
  const byDistance = (a, b) => a.distance - b.distance
  scored.sort((a, b) => {
    if (a.hasClosedOverlap !== b.hasClosedOverlap) return a.hasClosedOverlap ? 1 : -1
    if (preference === 'arterial') {
      const arterial = arterialOrNeutral(b.arterialRatio) - arterialOrNeutral(a.arterialRatio)
      if (arterial !== 0) return arterial
      if (a.penalty !== b.penalty) return a.penalty - b.penalty
      return byDistance(a, b)
    }
    if (preference === 'quiet') {
      const arterial = arterialOrNeutral(a.arterialRatio) - arterialOrNeutral(b.arterialRatio)
      if (arterial !== 0) return arterial
      if (a.penalty !== b.penalty) return a.penalty - b.penalty
      return byDistance(a, b)
    }
    if (a.penalty !== b.penalty) return a.penalty - b.penalty
    return byDistance(a, b)
  })
  return scored.map((item, index) => ({ ...item, rank: index, reason: reasonFor(item, index) }))
}
