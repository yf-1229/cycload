import { roadsOverlap } from './reportAggregation.ts'
import { distanceLabel } from './routeLimits.ts'
import { distanceMeters, pathDistanceMeters } from './distance.ts'
import { ja, translate } from './i18n.ts'
import type { LatLngTuple, OsrmStep, ReferenceRoute, Report, RouteCandidate } from './types.ts'

/** A scored route candidate: the candidate plus everything the ranking uses. */
export interface ScoredRouteCandidate extends RouteCandidate {
  arterialRatio: number | null
  overlaps: Report[]
  avoidCount: number
  closedCount: number
  penalty: number
  distance: number
  hasClosedOverlap: boolean
  referenceBonus: number
  referenceMeters: number
}

export type RankedRouteCandidate = ScoredRouteCandidate & { rank: number; reason: string }

export const ROUTE_PREFERENCES = [
  { value: 'recommended', labelKey: 'pref.recommended', descriptionKey: 'pref.recommended.desc' },
  { value: 'arterial', labelKey: 'pref.arterial', descriptionKey: 'pref.arterial.desc' },
  { value: 'quiet', labelKey: 'pref.quiet', descriptionKey: 'pref.quiet.desc' },
]

// Difficulty weights for route scoring: 注意(1)は軽い注意、避けたい(2)以上が
// 本格的なペナルティ、通れない(4)は選好に関わらず最下位にする veto とする。
// 情報レポート（駐輪場など）は走行の妨げにならないので数えない。
const DIFFICULTY_WEIGHTS: Record<number, number> = { 0: 0, 1: 1, 2: 10, 3: 30, 4: 100 }

/**
 * Estimate the arterial share from OSRM steps: distance on ref-bearing steps
 * (national/prefectural route numbers like "2", "246") over total step
 * distance. Measured steps carry { ref, name, distance }; a missing or empty
 * ref means a local street. Returns null when steps carry no usable distance,
 * so the caller can say "不明" instead of inventing 0%.
 */
export function arterialRatioFromSteps(steps: OsrmStep[] | unknown): number | null {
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

export function arterialLabel(ratio: number | null, language: string = 'ja'): string {
  if (ratio == null || !Number.isFinite(ratio)) return language === 'ja' ? ja('common.unknown') : translate('common.unknown', {}, language)
  return `${Math.round(ratio * 100)}%`
}

function candidateAsReport(candidatePoints: LatLngTuple[]): { road_geometry: { points: LatLngTuple[] } } {
  return { road_geometry: { points: candidatePoints } }
}

/**
 * Count Cycload road reports overlapping a candidate line. Uses the same cell
 * overlap the map aggregation uses, so "重なっている" means the same thing in
 * both places. Information reports are skipped: a water/toilet marker on the
 * line is not a reason to avoid it.
 */
export function overlappingRoadReports(candidatePoints: LatLngTuple[] | unknown, reports: Report[] | unknown): Report[] {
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

// 自転車レーン参照との重なりは加点(ボーナス)として扱い、報告の減点とは
// 独立させる。分離インフラほど強く、矢羽根・共用は弱く評価する。
// 「ペイントはインフラではない」の区別に対応する重み付けである。
const REFERENCE_KIND_WEIGHTS: Record<string, number> = {
  dedicated: 1, track: 1, route: 1,
  lane: 0.6, bicycle_road: 0.6, extra: 0.6,
  shared: 0.3, shared_path: 0.3, other: 0.3,
}
// 候補線と参照線の一致とみなす距離。OSM同士でも数mずれるため20mにする。
// 広げすぎると並行する別道路を拾うのでこれ以上は広げない。
const REFERENCE_MATCH_METERS = 20

function pointSegmentDistanceMeters(point: LatLngTuple, segmentStart: LatLngTuple, segmentEnd: LatLngTuple): number {
  const radians = Math.PI / 180
  const toXY = ([lat, lng]: LatLngTuple): [number, number] => [lng * radians * Math.cos(lat * radians), lat * radians]
  const [px, py] = toXY(point)
  const [ax, ay] = toXY(segmentStart)
  const [bx, by] = toXY(segmentEnd)
  const dx = bx - ax, dy = by - ay
  const lengthSquared = dx * dx + dy * dy
  const ratio = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared))
  const ex = ax + dx * ratio - px, ey = ay + dy * ratio - py
  return Math.sqrt(ex * ex + ey * ey) * 6371000
}

/**
 * 候補線が参照レイヤー(自転車レーン等)とどれだけ重なるかを測る。
 * 候補の各区間の中点が参照線の20m以内なら、その区間長に種別重みを
 * 掛けて加算する。返値は{ coveredMeters(重なり距離), bonus(加点) }。
 * 参照が空なら即座に0を返す(通常の2案比較では参照OFFもありうる)。
 */
export function referenceCoverage(candidatePoints: LatLngTuple[] | unknown, referenceRoutes: ReferenceRoute[] | unknown): { coveredMeters: number; bonus: number } {
  const empty = { coveredMeters: 0, bonus: 0 }
  if (!Array.isArray(candidatePoints) || candidatePoints.length < 2) return empty
  if (!Array.isArray(referenceRoutes) || referenceRoutes.length === 0) return empty
  const segments: { start: LatLngTuple; end: LatLngTuple; weight: number }[] = []
  for (const route of referenceRoutes) {
    const points = route?.points
    if (!Array.isArray(points) || points.length < 2) continue
    const weight = REFERENCE_KIND_WEIGHTS[route?.kind] ?? 0.3
    for (let index = 1; index < points.length; index++) {
      const start = points[index - 1], end = points[index]
      if (!Array.isArray(start) || !Array.isArray(end)) continue
      segments.push({ start: start as LatLngTuple, end: end as LatLngTuple, weight })
    }
  }
  if (segments.length === 0) return empty
  let coveredMeters = 0
  let bonus = 0
  for (let index = 1; index < candidatePoints.length; index++) {
    const start = candidatePoints[index - 1], end = candidatePoints[index]
    const length = distanceMeters(start, end)
    if (!Number.isFinite(length) || length <= 0) continue
    const mid = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
    let best = 0
    for (const segment of segments) {
      // 緯度経度そのままの粗いbboxで大半を捨てる(0.0003度≒30m強の余裕)。
      // 端点との距離ではなく区間のbboxで判定する。区間を跨ぐ中点は
      // 両端点から離れていても線に近いため、端点判定では捨ててしまう。
      const minLat = Math.min(segment.start[0], segment.end[0]) - 0.0003
      const maxLat = Math.max(segment.start[0], segment.end[0]) + 0.0003
      const minLng = Math.min(segment.start[1], segment.end[1]) - 0.0003
      const maxLng = Math.max(segment.start[1], segment.end[1]) + 0.0003
      if (mid[0] < minLat || mid[0] > maxLat || mid[1] < minLng || mid[1] > maxLng) continue
      if (pointSegmentDistanceMeters(mid as LatLngTuple, segment.start, segment.end) > REFERENCE_MATCH_METERS) continue
      if (segment.weight > best) best = segment.weight
    }
    if (best > 0) {
      coveredMeters += length
      bonus += length * best
    }
  }
  return { coveredMeters, bonus }
}

export function scoreCandidate(candidate: RouteCandidate, reports: Report[] = [], referenceRoutes: ReferenceRoute[] = []): ScoredRouteCandidate {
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
  // Number.isFinite is not a type guard; candidate.distance is a finite number here.
  const distance = Number.isFinite(candidate?.distance)
    ? (candidate?.distance as number)
    : pathDistanceMeters(candidate?.points || [])
  const reference = referenceCoverage(candidate?.points, referenceRoutes)
  return {
    ...candidate,
    arterialRatio,
    overlaps,
    avoidCount,
    closedCount,
    penalty,
    distance,
    hasClosedOverlap: closedCount > 0,
    referenceBonus: reference.bonus,
    referenceMeters: reference.coveredMeters,
  }
}

function reasonFor(scored: ScoredRouteCandidate, index: number, language: string): string {
  const t: (key: string, params?: Record<string, unknown>) => string =
    language === 'ja' ? ja : (key, params) => translate(key, params, language)
  const parts = []
  if (scored.hasClosedOverlap) {
    parts.push(t('route.reason.closed', { count: scored.closedCount }))
  } else if (scored.avoidCount > 0) {
    parts.push(t('route.reason.avoid', { count: scored.avoidCount }))
  } else {
    parts.push(t('route.reason.clear'))
  }
  parts.push(t('route.reason.arterial', { ratio: arterialLabel(scored.arterialRatio, language) }))
  parts.push(t('route.reason.distance', { distance: distanceLabel(scored.distance, language) }))
  if (Number(scored.referenceMeters) > 0) {
    parts.push(t('route.reason.reference', { distance: distanceLabel(scored.referenceMeters, language) }))
  }
  const prefix = index === 0 ? t('route.reason.recommendedPrefix') : ''
  return prefix + parts.join('・')
}

/**
 * Rank scored candidates by the user's preference. Safety vetoes first: any
 * line overlapping a 通れない report sorts last no matter the preference.
 * After that: おすすめ sorts by (penalty, reference bonus desc, distance),
 * 大通り優先 by (arterial desc, penalty, reference bonus desc, distance),
 * 裏道優先 by (arterial asc, penalty, reference bonus desc, distance).
 * Unknown arterial ratios sort as neutral (0.5) so a missing steps
 * payload can neither win nor lose on that axis. Reference bonus only
 * breaks ties after safety, so a lane never outranks avoiding a hazard.
 */
export function rankCandidates(candidates: RouteCandidate[] | unknown, reports: Report[] = [], preference: string = 'recommended', referenceRoutes: ReferenceRoute[] = [], language: string = 'ja'): RankedRouteCandidate[] {
  const scored: ScoredRouteCandidate[] = (Array.isArray(candidates) ? candidates : []).map((candidate) => scoreCandidate(candidate, reports, referenceRoutes))
  const arterialOrNeutral = (value: number | null): number => (value == null || !Number.isFinite(value) ? 0.5 : value)
  const byDistance = (a: ScoredRouteCandidate, b: ScoredRouteCandidate) => a.distance - b.distance
  const byReferenceBonus = (a: ScoredRouteCandidate, b: ScoredRouteCandidate) => (b.referenceBonus || 0) - (a.referenceBonus || 0)
  scored.sort((a, b) => {
    if (a.hasClosedOverlap !== b.hasClosedOverlap) return a.hasClosedOverlap ? 1 : -1
    if (preference === 'arterial') {
      const arterial = arterialOrNeutral(b.arterialRatio) - arterialOrNeutral(a.arterialRatio)
      if (arterial !== 0) return arterial
      if (a.penalty !== b.penalty) return a.penalty - b.penalty
      const bonus = byReferenceBonus(a, b)
      if (bonus !== 0) return bonus
      return byDistance(a, b)
    }
    if (preference === 'quiet') {
      const arterial = arterialOrNeutral(a.arterialRatio) - arterialOrNeutral(b.arterialRatio)
      if (arterial !== 0) return arterial
      if (a.penalty !== b.penalty) return a.penalty - b.penalty
      const bonus = byReferenceBonus(a, b)
      if (bonus !== 0) return bonus
      return byDistance(a, b)
    }
    if (a.penalty !== b.penalty) return a.penalty - b.penalty
    const bonus = byReferenceBonus(a, b)
    if (bonus !== 0) return bonus
    return byDistance(a, b)
  })
  return scored.map((item, index) => ({ ...item, rank: index, reason: reasonFor(item, index, language) }))
}
