import { distanceMeters, pathDistanceMeters } from './distance.ts'
import type { LatLngTuple } from './types.ts'

// 道のリアクション（👍良い道 / ✗通れない）の純粋ロジック。Worker とクライアントの
// 両方から使うので、ここには I/O を持たない。セルの考え方は reportAggregation.ts の
// roadCells() に倣うが、セルサイズはずれ許容のため約55m（緯度 0.0005° ≒ 55.6m、
// 経度は緯度35°で約45.6m）にする。roadCells の 0.00005°（約5.5m）では数mのずれで
// セルが変わりすぎて同一区間判定に使えない。

export const REACTION_CELL_DEGREES = 0.0005
export const SEGMENT_KEY_VERSION = 'r1'
// aggregateReactions の重なり判定の閾値。10m程度ずれた同一道路は同一グループに
// 束ね、50m以上離れた平行する別道路（裏道）は別グループに分けるため、間の25mを
// 閾値にする。判定は約55mセル（REACTION_CELL_DEGREES、segment_key と同じ粒度）で
// 候補を絞り、実距離で確定する。
export const REACTION_OVERLAP_METERS = 25
// 区間をサンプリングする間隔。閾値25mに対して十分細かく、かつ2km区間でも400点で
// 収まるように10mにする。
const REACTION_SAMPLE_METERS = 10

// v1 で許可する絵文字。👍（'good'）と✗通れない（'blocked'）の2つだけ（確定判断
// 2026-12-27）。他の絵文字は入れない。カラムは拡張を見越して持つが、API はこの2値以外を拒否する。
export const REACTION_EMOJIS = ['good', 'blocked'] as const
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number]

export const MIN_REACTION_POINTS = 2
// 2km のドラッグでも十分な点数上限（128点なら平均約16m間隔）。
export const MAX_REACTION_POINTS = 128
// 日本の概ねの範囲（本州〜沖縄・北海道を緩くカバー）。海外からの投稿はそもそも
// JPゲートで落ちるが、サーバー側でも範囲外ジオメトリは拒否する。
export const REACTION_MIN_LAT = 20
export const REACTION_MAX_LAT = 46
export const REACTION_MIN_LNG = 122
export const REACTION_MAX_LNG = 154
// 区間長のレンジ。長押し→ドラッグで範囲決定するため固定長ではなくレンジで受ける。
// 短すぎると「どこが良いのか」がぼやけ、長すぎると集計がばらける（概ね20m〜2km）。
export const MIN_REACTION_METERS = 20
export const MAX_REACTION_METERS = 2000
// 各2点間の上限。合計距離の上限で担保されるが、2点だけで2kmの区間も許すため
// 上限は区間長上限と一致させる。
export const MAX_REACTION_INTERVAL_METERS = MAX_REACTION_METERS

export const RECENT_REACTION_DAYS = 30

/** road_reactions の1行（Worker 側）に対応する純粋ロジックの入力。geometry は JSON 文字列も許す。 */
export interface ReactionRow {
  segment_key: string
  emoji: string
  geometry: unknown
  center_lat: number
  center_lng: number
  created_at: string
}

/** 集計済みの区間グループ（表示側が使う形）。 */
export interface ReactionGroup {
  segment_key: string
  emoji: string
  geometry: LatLngTuple[]
  center_lat: number
  center_lng: number
  count: number
  recent_count: number
}

export interface PopularReaction extends ReactionGroup {
  distance_meters: number
}

/** ジオメトリを検証済みの [lat, lng] 配列として取り出す。不正なら null。 */
export function parseReactionGeometry(geometry: unknown): LatLngTuple[] | null {
  if (!Array.isArray(geometry)) return null
  if (geometry.length < MIN_REACTION_POINTS || geometry.length > MAX_REACTION_POINTS) return null
  const points: LatLngTuple[] = []
  for (const point of geometry) {
    if (!Array.isArray(point) || point.length !== 2) return null
    const [lat, lng] = point
    // サーバー側検証として厳格に: 文字列 "35.0" など Number() で通る型は一切許可せず、
    // typeof number かつ有限数のみ通す。
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
    points.push([lat, lng])
  }
  return points
}

/**
 * 区間ジオメトリの検証。正しければ null、不正なら理由を返す。
 * サーバー側でクライアントの送信を検証するために使う（クライアントを信用しない）。
 */
export function validateReactionGeometry(geometry: unknown): string | null {
  const points = parseReactionGeometry(geometry)
  if (!points) return `区間の点は${MIN_REACTION_POINTS}〜${MAX_REACTION_POINTS}個の [lat, lng] ペアで指定してください`
  for (const [lat, lng] of points) {
    if (lat < REACTION_MIN_LAT || lat > REACTION_MAX_LAT || lng < REACTION_MIN_LNG || lng > REACTION_MAX_LNG) {
      return '区間が日本の範囲外です'
    }
  }
  for (let index = 1; index < points.length; index++) {
    if (distanceMeters(points[index - 1], points[index]) > MAX_REACTION_INTERVAL_METERS) return '区間の点間隔が異常です'
  }
  const total = pathDistanceMeters(points)
  if (total < MIN_REACTION_METERS || total > MAX_REACTION_METERS) return `区間の長さは${MIN_REACTION_METERS}m〜${MAX_REACTION_METERS}mで指定してください`
  return null
}

function reactionCellKey(lat: number, lng: number): string {
  return `${Math.round(lat / REACTION_CELL_DEGREES)}:${Math.round(lng / REACTION_CELL_DEGREES)}`
}

// FNV-1a 64bit。純粋関数として同期で使えること（crypto.subtle は非同期なので不可）。
function fnv1a64(input: string): string {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let index = 0; index < input.length; index++) {
    hash ^= BigInt(input.charCodeAt(index))
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

/**
 * 区間ジオメトリから決定的な segment_key を生成する。
 * - 方向に依存しない: セル集合をソートしてハッシュする（逆向きでも同じキー）。
 * - 数m〜十数mのずれに耐える: 区間の両端のセルはずれで変わりやすいので、
 *   セル集合の「内側」（8近傍に2つ以上の仲間がいるセル）だけをキーに使う。
 *   ただし短い区間では内側が空になるので、その場合はセル集合全体にフォールバックする。
 * - 残る境界ケース（セル境界をまたぐずれ）ではキーが分かれることがあるが、表示側の
 *   aggregateReactions はジオメトリの重なりで束ねるので、表示は割れない。キーは
 *   もっぱら 1人1区間1票 の重複防止に使う。
 */
export function segmentKeyForGeometry(geometry: unknown): string | null {
  const points = parseReactionGeometry(geometry)
  if (!points) return null
  const cells = new Set<string>()
  for (let index = 1; index < points.length; index++) {
    const [startLat, startLng] = points[index - 1]
    const [endLat, endLng] = points[index]
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(endLat - startLat), Math.abs(endLng - startLng)) / REACTION_CELL_DEGREES))
    for (let step = 0; step <= steps; step++) {
      const ratio = step / steps
      cells.add(reactionCellKey(startLat + (endLat - startLat) * ratio, startLng + (endLng - startLng) * ratio))
    }
  }
  const parsed = [...cells].map((key) => key.split(':').map(Number) as [number, number])
  const interior = cells.size > 2
    ? [...cells].filter((key) => {
        const [latCell, lngCell] = key.split(':').map(Number)
        let neighbors = 0
        for (const [otherLat, otherLng] of parsed) {
          if (Math.abs(otherLat - latCell) <= 1 && Math.abs(otherLng - lngCell) <= 1 && !(otherLat === latCell && otherLng === lngCell)) neighbors++
        }
        return neighbors >= 2
      })
    : [...cells]
  const core = interior.length > 0 ? interior : [...cells]
  return `${SEGMENT_KEY_VERSION}:${fnv1a64(core.slice().sort().join('|'))}`
}

interface ReactionSegmentEntry {
  bounds: { south: number; west: number; north: number; east: number }
  cells: Set<string>
  samples: LatLngTuple[]
}

// aggregateReactions は同じ points 配列を繰り返し比較するので、セル集合・bbox・
// サンプル点を points 配列ごとにキャッシュする（WeakMap なので再集計でリークしない）。
const segmentCache = new WeakMap<LatLngTuple[], ReactionSegmentEntry>()

function reactionSegmentEntry(points: LatLngTuple[]): ReactionSegmentEntry {
  const cached = segmentCache.get(points)
  if (cached) return cached
  const bounds = { south: Infinity, west: Infinity, north: -Infinity, east: -Infinity }
  const cells = new Set<string>()
  const samples: LatLngTuple[] = []
  for (const [lat, lng] of points) {
    if (lat < bounds.south) bounds.south = lat
    if (lat > bounds.north) bounds.north = lat
    if (lng < bounds.west) bounds.west = lng
    if (lng > bounds.east) bounds.east = lng
  }
  for (let index = 1; index < points.length; index++) {
    const start = points[index - 1]
    const end = points[index]
    const steps = Math.max(1, Math.ceil(distanceMeters(start, end) / REACTION_SAMPLE_METERS))
    for (let step = 0; step <= steps; step++) {
      const ratio = step / steps
      const lat = start[0] + (end[0] - start[0]) * ratio
      const lng = start[1] + (end[1] - start[1]) * ratio
      samples.push([lat, lng])
      cells.add(reactionCellKey(lat, lng))
    }
  }
  const entry = { bounds, cells, samples }
  segmentCache.set(points, entry)
  return entry
}

// 約55mセルの近傍（8近傍）同士が接していれば候補あり。閾値25mはセル幅（緯度約55.6m、
// 経度は緯度35°で約45.6m）より小さいので、実際に25m以内に近づく2区間は必ず
// 8近傍で接する。逆は成り立たないので、最後は実距離で確定する。
function cellsNear(a: Set<string>, b: Set<string>): boolean {
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a]
  for (const key of smaller) {
    const [latCell, lngCell] = key.split(':').map(Number)
    for (let dLat = -1; dLat <= 1; dLat++) {
      for (let dLng = -1; dLng <= 1; dLng++) {
        if (larger.has(`${latCell + dLat}:${lngCell + dLng}`)) return true
      }
    }
  }
  return false
}

// 点 p から線分 ab までの距離（メートル）。閾値が25mと小さいので等距離近似で十分。
function pointSegmentDistanceMeters(p: LatLngTuple, a: LatLngTuple, b: LatLngTuple): number {
  const xScale = 111320 * Math.cos((p[0] * Math.PI) / 180)
  const yScale = 110540
  const px = p[1] * xScale, py = p[0] * yScale
  const ax = a[1] * xScale, ay = a[0] * yScale
  const dx = b[1] * xScale - ax, dy = b[0] * yScale - ay
  const lengthSq = dx * dx + dy * dy
  let ratio = lengthSq === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / lengthSq
  ratio = Math.max(0, Math.min(1, ratio))
  return Math.hypot(px - (ax + ratio * dx), py - (ay + ratio * dy))
}

function minDistanceToPolylineMeters(p: LatLngTuple, points: LatLngTuple[]): number {
  let best = Infinity
  for (let index = 1; index < points.length; index++) {
    best = Math.min(best, pointSegmentDistanceMeters(p, points[index - 1], points[index]))
  }
  return best
}

/**
 * 2つの区間ジオメトリが「同じ道路の区間」として重なるか。
 * reportAggregation の roadsOverlap（5.5mセル）はずれ許容が小さすぎて10mずれた
 * 同一道路が別グループに割れるため、reactions 専用に約55mセル（segment_key と
 * 同じ粒度）で候補を絞り、サンプル点と他方の折れ線の実距離が
 * REACTION_OVERLAP_METERS 以下なら重なりとみなす。
 */
export function reactionSegmentsOverlap(a: LatLngTuple[], b: LatLngTuple[]): boolean {
  const aEntry = reactionSegmentEntry(a)
  const bEntry = reactionSegmentEntry(b)
  const latMargin = REACTION_OVERLAP_METERS / 111320
  const midLat = (aEntry.bounds.north + bEntry.bounds.south) / 2
  const lngMargin = REACTION_OVERLAP_METERS / (111320 * Math.max(0.1, Math.cos((midLat * Math.PI) / 180)))
  if (aEntry.bounds.north + latMargin < bEntry.bounds.south || bEntry.bounds.north + latMargin < aEntry.bounds.south) return false
  if (aEntry.bounds.east + lngMargin < bEntry.bounds.west || bEntry.bounds.east + lngMargin < aEntry.bounds.west) return false
  if (!cellsNear(aEntry.cells, bEntry.cells)) return false
  const [samples, other] = aEntry.samples.length <= bEntry.samples.length ? [aEntry.samples, b] : [bEntry.samples, a]
  for (const sample of samples) {
    if (minDistanceToPolylineMeters(sample, other) <= REACTION_OVERLAP_METERS) return true
  }
  return false
}

/** 区間の中心（表示・bbox検索用）。頂点の平均で十分に決定的。 */
export function reactionCenter(points: LatLngTuple[]): { center_lat: number; center_lng: number } {
  const lat = points.reduce((sum, point) => sum + point[0], 0) / points.length
  const lng = points.reduce((sum, point) => sum + point[1], 0) / points.length
  return { center_lat: lat, center_lng: lng }
}

function parseRowDate(value: unknown): number {
  const time = value ? new Date(value as string).getTime() : NaN
  return Number.isFinite(time) ? time : 0
}

/**
 * 重なる区間同士をグループ化して返す純粋関数。
 * 重なり判定は reactionSegmentsOverlap（約55mセルの候補絞り＋実距離確定、bbox事前判定つき）
 * を使うので、10m程度ずれた同一道路は同一グループになる。viewport 内の件数上限が
 * あれば O(n^2) でも実用上 bounded になる。
 */
export function aggregateReactions(rows: ReactionRow[], now = Date.now()): ReactionGroup[] {
  const cutoff = now - RECENT_REACTION_DAYS * 24 * 60 * 60 * 1000
  const usable = rows.flatMap((row) => {
    const geometry = typeof row.geometry === 'string' ? safeParse(row.geometry) : row.geometry
    const points = parseReactionGeometry(geometry)
    if (!points || !Number.isFinite(row.center_lat) || !Number.isFinite(row.center_lng)) return []
    return [{ row, points }]
  })
  // 👍と✗は重なっていても別グループに集計する（emoji ごとに分ける）。同じ絵文字の
  // 重なり区間だけが1グループになる。
  const groups: { emoji: string; items: { row: ReactionRow; points: LatLngTuple[] }[] }[] = []
  for (const item of usable) {
    const emoji = String(item.row.emoji || 'good')
    const group = groups.find((candidate) => candidate.emoji === emoji
      && candidate.items.some((member) => reactionSegmentsOverlap(member.points, item.points)))
    if (group) group.items.push(item)
    else groups.push({ emoji, items: [item] })
  }
  return groups.map((group) => {
    const sorted = group.items.slice().sort((a, b) => parseRowDate(b.row.created_at) - parseRowDate(a.row.created_at))
    const representative = sorted[0]
    const keyCounts = new Map<string, number>()
    for (const item of group.items) keyCounts.set(item.row.segment_key, (keyCounts.get(item.row.segment_key) || 0) + 1)
    let segmentKey = representative.row.segment_key
    let best = -1
    for (const [key, count] of keyCounts) {
      if (count > best) { best = count; segmentKey = key }
    }
    return {
      segment_key: segmentKey,
      emoji: group.emoji,
      geometry: representative.points,
      center_lat: group.items.reduce((sum, item) => sum + item.row.center_lat, 0) / group.items.length,
      center_lng: group.items.reduce((sum, item) => sum + item.row.center_lng, 0) / group.items.length,
      count: group.items.length,
      recent_count: group.items.filter((item) => parseRowDate(item.row.created_at) >= cutoff).length,
    }
  }).sort((a, b) => b.count - a.count || b.recent_count - a.recent_count)
}

function safeParse(value: string): unknown {
  try { return JSON.parse(value) } catch { return null }
}

/**
 * 「近くの人気の道」順に並べる純粋関数。半径内のグループを件数降順（同数なら近い順）で返す。
 * 人気の道は👍（'good'）のみを対象にする。✗は「通れない」情報であって人気ではない。
 */
export function popularReactions(groups: ReactionGroup[], origin: { lat: number; lng: number }, limit: number, radiusMeters = 5000): PopularReaction[] {
  return groups
    .filter((group) => group.emoji === 'good')
    .map((group) => ({ ...group, distance_meters: Math.round(distanceMeters(origin, { lat: group.center_lat, lng: group.center_lng }) * 10) / 10 }))
    .filter((group) => group.distance_meters <= radiusMeters)
    .sort((a, b) => b.count - a.count || a.distance_meters - b.distance_meters)
    .slice(0, Math.max(1, limit))
}
