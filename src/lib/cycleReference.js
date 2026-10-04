// OSM自転車インフラの参照レイヤー（テスト用）。
//
// ネット文献の自動importはしない。理由はAGENTS.mdの通り:
// ライセンス(著作権)・鮮度・位置精度が保証できず、3人確認モデルと衝突する。
// 公開オープンデータを使う場合も、報告DB(reports)には入れず、
// 出典表示付き・有効期限付きの別レイヤーとして分離表示する。
//
// このモジュールはその方針の実装である:
// - データ源はOpenStreetMapのcycleway系タグのみ(ODbL。出典表示で利用可)。
//   ブログ・まとめ記事の転記は著作権上扱わない。
// - Overpass APIから表示範囲分だけ取得し、reportsテーブルには一切保存しない。
// - 取得結果はメモリキャッシュにTTL付きで保持し、期限切れは再取得する。
// - 全国一括取得はしない。Overpassのtimeoutとブラウザ負荷のため、
//   ズームと範囲でゲートする(狭い範囲のテスト用)。
import { distanceMeters } from './distance.js'

export const CYCLE_REFERENCE_OVERPASS_URL = 'https://overpass-api.de/api/interpreter'
// 参照表示は生データのコピーではなく「ある時点のスナップショット」として扱う。
// OSMは日々更新されるため、24時間で期限切れにして再取得させる。
export const CYCLE_REFERENCE_TTL_MS = 24 * 60 * 60 * 1000
// ズーム14未満の広域でOverpassに投げると数万wayが返り、
// タイムアウトとメモリの両方で落ちる。狭い範囲のテストに限定する。
export const CYCLE_REFERENCE_MIN_ZOOM = 14
// 1辺あたり約13km(緯度0.12度)。東京23区の1/3程度。
// これ以上の範囲は「拡大してください」に倒し、リクエスト自体出さない。
export const CYCLE_REFERENCE_MAX_SPAN_DEG = 0.12
export const CYCLE_REFERENCE_TIMEOUT_MS = 15 * 1000
const CACHE_LIMIT = 32

const cache = new Map()

function copyRoutes(routes) {
  return routes.map((route) => ({
    ...route,
    points: route.points.map(([lat, lng]) => [lat, lng]),
    tags: { ...route.tags },
  }))
}

export function clearCycleReferenceCache() {
  cache.clear()
}

export function referenceCacheKey(bounds) {
  // パンの微振動でキーが割れないよう、約100m(0.001度)に丸める。
  // 端が欠ける可能性はあるが、参照レイヤーの誤差としては許容する。
  // 報告の集約セル(0.00005度)より粗いのは意図的である。
  const round = (value) => Number(value).toFixed(3)
  return `${round(bounds.south)}:${round(bounds.west)}:${round(bounds.north)}:${round(bounds.east)}`
}

function readCache(key, now = Date.now()) {
  const entry = cache.get(key)
  if (!entry) return undefined
  if (now - entry.fetchedAt > CYCLE_REFERENCE_TTL_MS) {
    cache.delete(key)
    return undefined
  }
  // LRU:読んだものを末尾へ。
  cache.delete(key)
  cache.set(key, entry)
  return copyRoutes(entry.routes)
}

function writeCache(key, routes, now = Date.now()) {
  cache.delete(key)
  cache.set(key, { routes: copyRoutes(routes), fetchedAt: now })
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
}

export function isReferenceBoundsAllowed(bounds, zoom) {
  if (!bounds) return false
  if (!Number.isFinite(zoom) || zoom < CYCLE_REFERENCE_MIN_ZOOM) return false
  const { south, west, north, east } = bounds
  if (![south, west, north, east].every(Number.isFinite)) return false
  if (south > north || west > east) return false
  if (north - south > CYCLE_REFERENCE_MAX_SPAN_DEG) return false
  if (east - west > CYCLE_REFERENCE_MAX_SPAN_DEG) return false
  return true
}

export function referenceBlockReason(bounds, zoom) {
  if (!bounds) return 'idle'
  if (!Number.isFinite(zoom) || zoom < CYCLE_REFERENCE_MIN_ZOOM) return 'zoomed-out'
  const { south, west, north, east } = bounds
  if (north - south > CYCLE_REFERENCE_MAX_SPAN_DEG || east - west > CYCLE_REFERENCE_MAX_SPAN_DEG) return 'too-wide'
  return 'idle'
}

export function buildOverpassQuery(bounds) {
  const bbox = `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`
  // highway=cycleway(専用道)と、車道タグのcycleway系(lane/track/shared)を両方拾う。
  // 日本の自転車レーンはcycleway=lane + cycleway:lane=advisory/exclusive、
  // 矢羽根はcycleway=shared_laneが中心(AGENTS.mdの命名に合わせ原文ママ)。
  // bicycle=designatedのpath/footwayは自転車歩行者道の取りこぼし拾い用。
  return `[out:json][timeout:25];(`
    + `way["highway"="cycleway"](${bbox});`
    + `way["cycleway"~"lane|track|opposite|share"](${bbox});`
    + `way["cycleway:left"~"lane|track|opposite|share"](${bbox});`
    + `way["cycleway:right"~"lane|track|opposite|share"](${bbox});`
    + `way["cycleway:both"~"lane|track|opposite|share"](${bbox});`
    + `way["bicycle"="designated"]["highway"~"path|footway"](${bbox});`
    + `);out geom;`
}

function classifyCycleway(tags) {
  const values = [
    tags?.cycleway,
    tags?.['cycleway:left'],
    tags?.['cycleway:right'],
    tags?.['cycleway:both'],
  ].filter(Boolean).join(' ')
  if (tags?.highway === 'cycleway') return 'dedicated'
  if (/track/.test(values)) return 'track'
  if (/(^|[\s|])lane([\s|]|$)/.test(` ${values} `)) return 'lane'
  if (/share|opposite/.test(values)) return 'shared'
  return 'other'
}

export function cyclewayKindLabel(kind) {
  if (kind === 'dedicated') return '自転車専用道'
  if (kind === 'track') return '自転車道(縁石等で分離)'
  if (kind === 'lane') return '自転車レーン'
  if (kind === 'shared') return '矢羽根・共用表示'
  return '自転車通行可'
}

// Overpassのway.geometryは{lat,lon}の配列。GeoJSON化せずLeafletの
// [lat,lng]配列に直す。報告のroad_geometryと形を合わせることで、
// MapView側の描画コードを使い回せる。
export function parseOverpassCycleways(json) {
  const elements = Array.isArray(json?.elements) ? json.elements : []
  const routes = []
  for (const element of elements) {
    if (element?.type !== 'way' || !Array.isArray(element?.geometry)) continue
    const points = []
    for (const node of element.geometry) {
      const lat = Number(node?.lat)
      const lng = Number(node?.lon ?? node?.lng)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue
      points.push([lat, lng])
    }
    if (points.length < 2) continue
    // 隣接ノードが1km超のwayは描画上のゴミ(関係線の欠損等)なので落とす。
    // 報告の1kmルールと同じ定数を使うが、意味は「表示の破綻防止」である。
    if (points.slice(1).some((point, index) => distanceMeters(points[index], point) > 1000)) continue
    const tags = element.tags && typeof element.tags === 'object' ? element.tags : {}
    routes.push({
      id: `osm-${element.id}`,
      points,
      kind: classifyCycleway(tags),
      name: typeof tags.name === 'string' ? tags.name : null,
      tags,
    })
  }
  return routes
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return
  const error = new Error('自転車参照の取得を中止しました')
  error.name = 'AbortError'
  throw error
}

/**
 * 表示範囲のOSM自転車インフラを取得する。reportsには保存しない。
 * キャッシュヒットはネットワークも1秒スロットも消費しない。
 * 失敗(429/オフライン/非OK)はキャッシュしないので次回再試行できる。
 */
export async function fetchCycleReference(bounds, { signal, zoom } = {}) {
  throwIfAborted(signal)
  if (!isReferenceBoundsAllowed(bounds, zoom)) {
    throw new RangeError('reference bounds not allowed')
  }
  const key = referenceCacheKey(bounds)
  const cached = readCache(key)
  if (cached !== undefined) return { routes: cached, cached: true, key }

  const query = buildOverpassQuery(bounds)
  throwIfAborted(signal)
  const timeout = AbortSignal.timeout(CYCLE_REFERENCE_TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response
  try {
    response = await fetch(CYCLE_REFERENCE_OVERPASS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ data: query }),
      signal: combined,
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    throw new Error('自転車参照データに接続できませんでした')
  }
  if (!response.ok) throw new Error(`自転車参照データの取得に失敗しました(HTTP ${response.status})`)
  let json
  try {
    json = await response.json()
  } catch {
    throw new Error('自転車参照データの形式が正しくありません')
  }
  const routes = parseOverpassCycleways(json)
  writeCache(key, routes)
  return { routes: copyRoutes(routes), cached: false, key }
}
