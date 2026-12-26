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
import { distanceMeters } from './distance.ts'
import { ja, t, translate } from './i18n.ts'
import type { Bounds, BuildEnv, CyclewayKind, Language, LatLngTuple, ReferenceRoute } from './types.ts'

interface OverpassNode { lat?: unknown; lon?: unknown; lng?: unknown }
interface OverpassMember { ref?: unknown; role?: unknown; geometry?: OverpassNode[] }
interface OverpassElement {
  type?: string
  id?: number | string
  geometry?: OverpassNode[]
  tags?: Record<string, unknown> | null
  members?: OverpassMember[]
}

interface CacheEntry {
  routes: ReferenceRoute[]
  truncated: boolean
  fetchedAt: number
}

export const CYCLE_REFERENCE_OVERPASS_URL = 'https://overpass-api.de/api/interpreter'
// overpass-api.deが混雑・規制で落ちることがあるため、順に試す。
// どこもダメなら最後のエラーを投げる。キャッシュは成功時のみ書く。
export const CYCLE_REFERENCE_OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
]
// 参照表示は生データのコピーではなく「ある時点のスナップショット」として扱う。
// OSMは日々更新されるため、24時間で期限切れにして再取得させる。
export const CYCLE_REFERENCE_TTL_MS = 24 * 60 * 60 * 1000
// ズーム14未満の広域でOverpassに投げると数万wayが返り、
// タイムアウトとメモリの両方で落ちる。狭い範囲のテストに限定する。
export const CYCLE_REFERENCE_MIN_ZOOM = 14
// 1辺あたり約13km(緯度0.12度)。東京23区の1/3程度。
// これ以上の範囲は「拡大してください」に倒し、リクエスト自体出さない。
export const CYCLE_REFERENCE_MAX_SPAN_DEG = 0.12
// 詳細取得(歩行者自転車道まで含む)は狭い範囲に限定する。
// 都心で数千wayを返すため、0.06度(約6-7km)以下でのみ有効にする。
// ズーム条件は緩め(14以上)で、実コストを決めるのは範囲の狭さである。
export const CYCLE_REFERENCE_FULL_SPAN_DEG = 0.06
export const CYCLE_REFERENCE_FULL_MIN_ZOOM = 14
// 1エンドポイントあたり12秒。3ミラー順試行のため最悪でも36秒で打ち切る。
// 以前25秒だったが、体感が悪く、Overpass側クエリも10秒に絞ったため合わせた。
// 長い待ちの主因は(1)逐次フォールバックの積み上げ (2)巨大応答のJSON化だった。
export const CYCLE_REFERENCE_TIMEOUT_MS = 12 * 1000
// 応答の上限件数。都心0.12度で数千way返るとJSONが数MBになり
// パースだけで数秒かかるため、上限で打ち切る。多い分は狭めて再取得させる。
export const CYCLE_REFERENCE_OUT_LIMIT = 800
const CACHE_LIMIT = 32

const cache = new Map<string, CacheEntry>()

function copyRoutes(routes: ReferenceRoute[]): ReferenceRoute[] {
  return routes.map((route) => ({
    ...route,
    points: route.points.map(([lat, lng]) => [lat, lng] as LatLngTuple),
    tags: { ...route.tags },
  }))
}

export function clearCycleReferenceCache() {
  cache.clear()
}

// D1 行の source は importer が入れた文字列で、OSM 由来は `OpenStreetMap`
// （新 importer）と `osm`/`osm-route`（Overpass 経路・旧行）が混在する。
// 出典表示と件数内訳はこの判定ひとつを通す。
export function isOsmSource(source: unknown) {
  if (typeof source !== 'string' || !source) return false
  return /^osm(-|$)/i.test(source) || source.toLowerCase() === 'openstreetmap'
}

export function referenceCacheKey(bounds: Bounds, detail = 'standard') {
  // パンの微振動でキーが割れないよう、約100m(0.001度)に丸める。
  // 端が欠ける可能性はあるが、参照レイヤーの誤差としては許容する。
  // 報告の集約セル(0.00005度)より粗いのは意図的である。
  // detail違い(standard/full)で中身が違うためキーを分ける。
  const round = (value: number) => Number(value).toFixed(3)
  return `${round(bounds.south)}:${round(bounds.west)}:${round(bounds.north)}:${round(bounds.east)}:${detail}`
}

function readCache(key: string, now = Date.now()) {
  const entry = cache.get(key)
  if (!entry) return undefined
  if (now - entry.fetchedAt > CYCLE_REFERENCE_TTL_MS) {
    cache.delete(key)
    return undefined
  }
  // LRU:読んだものを末尾へ。
  cache.delete(key)
  cache.set(key, entry)
  return { routes: copyRoutes(entry.routes), truncated: Boolean(entry.truncated) }
}

function writeCache(key: string, routes: ReferenceRoute[], truncated = false, now = Date.now()) {
  cache.delete(key)
  // truncated も一緒に持つ。キャッシュヒットで「一部のみ」の注意書きが
  // 消えると、利用者は欠けた地図を完全な地図だと思う。
  cache.set(key, { routes: copyRoutes(routes), truncated: Boolean(truncated), fetchedAt: now })
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

export function isReferenceBoundsAllowed(bounds: Bounds | null | undefined, zoom: number) {
  if (!bounds) return false
  if (!Number.isFinite(zoom) || zoom < CYCLE_REFERENCE_MIN_ZOOM) return false
  const { south, west, north, east } = bounds
  if (![south, west, north, east].every(Number.isFinite)) return false
  if (south > north || west > east) return false
  if (north - south > CYCLE_REFERENCE_MAX_SPAN_DEG) return false
  if (east - west > CYCLE_REFERENCE_MAX_SPAN_DEG) return false
  return true
}

export function referenceBlockReason(bounds: Bounds | null | undefined, zoom: number) {
  if (!bounds) return 'idle'
  if (!Number.isFinite(zoom) || zoom < CYCLE_REFERENCE_MIN_ZOOM) return 'zoomed-out'
  const { south, west, north, east } = bounds
  if (north - south > CYCLE_REFERENCE_MAX_SPAN_DEG || east - west > CYCLE_REFERENCE_MAX_SPAN_DEG) return 'too-wide'
  return 'idle'
}

export function getQueryDetail(bounds: Bounds | null | undefined, zoom: number) {
  // 0.06度以下の狭範囲でのみ歩行者自転車道まで拾う。
  // 都心のpath/footwayは数が多く、広範囲で投げるとタイムアウトするため。
  // ズームは14以上あればよく、コストを決めるのは範囲の狭さである。
  if (!bounds || !Number.isFinite(zoom) || zoom < CYCLE_REFERENCE_FULL_MIN_ZOOM) return 'standard'
  const spanLat = bounds.north - bounds.south
  const spanLng = bounds.east - bounds.west
  if (!Number.isFinite(spanLat) || !Number.isFinite(spanLng)) return 'standard'
  if (spanLat <= CYCLE_REFERENCE_FULL_SPAN_DEG && spanLng <= CYCLE_REFERENCE_FULL_SPAN_DEG) return 'full'
  return 'standard'
}

export function buildOverpassQuery(bounds: Bounds, { detail = 'standard' }: { detail?: string } = {}) {
  const bbox = `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`
  // highway=cycleway(専用道)と、車道タグのcycleway系(lane/track/shared)を両方拾う。
  // 日本の自転車レーンはcycleway=lane + cycleway:lane=advisory/exclusive、
  // 矢羽根はcycleway=shared_laneが中心(AGENTS.mdの命名に合わせ原文ママ)。
  // full時のみ歩行者自転車道(path/footway + bicycle=yes/designated)と
  // bicycle_road=yesまで拾う。日本は「普通自転車歩道通行可」の歩道が多く、
  // ここを入れないと実態よりかなり少なく見える。一方で都心部では数千wayに
  // なるため、狭範囲(full)のみで投げる二段構えにしている。
  // route=bicycleリレーション(サイクリングロード等の公認ルート)は件数が少なく
  // 軽いためstandard/full共通で拾う。数が少ない割に「線がある」実感に効く。
  // out geomに件数上限を付ける。都心の広範囲では上限で打ち切られ、
  // その場合は狭めて再取得させる(巨大JSONのパース待ちより速い)。
  const outClause = `out geom ${CYCLE_REFERENCE_OUT_LIMIT};`
  const base = `[out:json][timeout:10];(`
    + `way["highway"="cycleway"](${bbox});`
    + `way["cycleway"~"lane|track|opposite|share"](${bbox});`
    + `way["cycleway:left"~"lane|track|opposite|share"](${bbox});`
    + `way["cycleway:right"~"lane|track|opposite|share"](${bbox});`
    + `way["cycleway:both"~"lane|track|opposite|share"](${bbox});`
    + `rel["route"="bicycle"](${bbox});`
  if (detail !== 'full') return `${base});${outClause}`
  return `${base}`
    + `way["highway"~"^(path|footway)$"]["bicycle"~"^(designated|yes)$"](${bbox});`
    + `way["bicycle_road"="yes"](${bbox});`
    + `);${outClause}`
}

// tools/fetch-osm-bike.py の classify_cycleway と 1:1。片方だけ直ると
// Overpass 経由と D1 経由で kind がずれるので、パリティテストで固定する。
export function classifyCycleway(tags: Record<string, unknown> | null | undefined): CyclewayKind {
  const values = [
    tags?.cycleway,
    tags?.['cycleway:left'],
    tags?.['cycleway:right'],
    tags?.['cycleway:both'],
  ].filter(Boolean).join(' ')
  // route=bicycleリレーション由来。サイクリングロード等の公認ルート。
  if (tags?.route === 'bicycle') return 'route'
  if (tags?.highway === 'cycleway') return 'dedicated'
  if (/track/.test(values)) return 'track'
  if (/(^|[\s|])lane([\s|]|$)/.test(` ${values} `)) return 'lane'
  if (/share|opposite/.test(values)) return 'shared'
  // full取得で拾う分。日本の自転車歩行者道(path/footway + bicycle=yes/designated)と
  // bicycle_roadを区別して凡例に出す。
  if (tags?.bicycle_road === 'yes') return 'bicycle_road'
  if ((tags?.highway === 'path' || tags?.highway === 'footway')
    && (tags?.bicycle === 'designated' || tags?.bicycle === 'yes')) return 'shared_path'
  return 'other'
}

export function cyclewayKindLabel(kind: string, language: Language = 'ja') {
  const t = (key: string, params?: Record<string, unknown>) => (language === 'ja' ? ja(key, params) : translate(key, params, language))
  if (kind === 'dedicated') return t('reference.kindDedicated')
  if (kind === 'track') return t('reference.kindTrack')
  if (kind === 'lane') return t('reference.kindLane')
  if (kind === 'shared') return t('reference.kindShared')
  if (kind === 'shared_path') return t('reference.kindSharedPath')
  if (kind === 'bicycle_road') return t('reference.kindBicycleRoad')
  if (kind === 'route') return t('reference.kindRoute')
  if (kind === 'extra') return t('reference.kindExtra')
  return t('reference.kindOther')
}

// 報告の走りにくさ5色(緑黄橙赤黒)・ルート線の青と被らないよう、
// 参照レイヤーは青〜紫〜スレート系の4群にまとめる。種別ごとの完全な
// 虹色分けは報告色との混同を招くためしない。凡例と描画で共有する。
export const REFERENCE_KIND_STYLES = [
  { kinds: ['route'], labelKey: 'reference.groupRoute', color: '#6a1b9a', dashed: false },
  { kinds: ['dedicated', 'track'], labelKey: 'reference.groupDedicated', color: '#1565c0', dashed: false },
  { kinds: ['lane', 'bicycle_road', 'extra'], labelKey: 'reference.groupLane', color: '#0e8a9e', dashed: false },
  { kinds: ['shared', 'shared_path', 'other'], labelKey: 'reference.groupShared', color: '#607d8b', dashed: true },
]

export function referenceStyleFor(kind: string) {
  // The styles array is a non-empty literal, so the fallback group always exists.
  const group = REFERENCE_KIND_STYLES.find((entry) => entry.kinds.includes(kind))
    || REFERENCE_KIND_STYLES.at(-1)!
  return {
    color: group.color,
    weight: 6,
    opacity: 0.9,
    ...(group.dashed ? { dashArray: '8 7' } : {}),
  }
}

const WIDTH_KEYS = ['cycleway:both:width', 'cycleway:left:width', 'cycleway:right:width', 'cycleway:width', 'width']

/**
 * OSMタグから幅員・設置側・進行方向の表示文言を抜く。タイル画像では
 * 判別できない属性で、ポップアップの基本情報にする。無いものはnull。
 */
export function describeCyclewayTags(tags: Record<string, unknown> | null | undefined, language: Language = 'ja') {
  const t = (key: string) => (language === 'ja' ? ja(key) : translate(key, {}, language))
  const source: Record<string, unknown> = tags && typeof tags === 'object' ? tags : {}
  let width = null
  for (const key of WIDTH_KEYS) {
    const value = Number.parseFloat(String(source[key]))
    if (Number.isFinite(value) && value > 0 && value < 100) { width = `${value}m`; break }
  }
  const hasBoth = source['cycleway:both'] != null
  const hasLeft = source['cycleway:left'] != null
  const hasRight = source['cycleway:right'] != null
  const hasCenter = source.cycleway != null
  let sides = null
  if (hasBoth || (hasLeft && hasRight)) sides = t('reference.bothSides')
  else if (hasLeft) sides = t('reference.leftSide')
  else if (hasRight) sides = t('reference.rightSide')
  else if (hasCenter) sides = t('reference.bothSides')
  const onewayBike = String(source['oneway:bicycle'] ?? '').toLowerCase()
  const oneway = String(source.oneway ?? '').toLowerCase()
  let direction = null
  if (onewayBike === 'no') direction = t('reference.twoWayBikes')
  else if (['yes', 'true', '1', '-1'].includes(oneway)) direction = t('reference.oneWay')
  else if (oneway === 'no' || oneway === 'false' || oneway === '0') direction = t('reference.twoWay')
  return { width, sides, direction }
}

// Overpassのway.geometryは{lat,lon}の配列。GeoJSON化せず地図の
// [lat,lng]配列に直す。報告のroad_geometryと形を合わせることで、
// MapView側の描画コードを使い回せる。
// relation(route=bicycle)はmembers[].geometryを1本ずつ起こす。
// リレーション自体に線形がないため、メンバーway単位で返す。
function pointsFromGeometry(geometry: OverpassNode[] | null | undefined) {
  const points: LatLngTuple[] = []
  for (const node of geometry || []) {
    const lat = Number(node?.lat)
    const lng = Number(node?.lon ?? node?.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue
    points.push([lat, lng] as LatLngTuple)
  }
  return points
}

function isUsableLine(points: LatLngTuple[]) {
  if (points.length < 2) return false
  // 隣接ノードが1km超のwayは描画上のゴミ(関係線の欠損等)なので落とす。
  // 報告の1kmルールと同じ定数を使うが、意味は「表示の破綻防止」である。
  return !points.slice(1).some((point, index) => distanceMeters(points[index], point) > 1000)
}

export function parseOverpassCycleways(json: { elements?: unknown; routes?: unknown } | null | undefined) {
  const elements: OverpassElement[] = Array.isArray(json?.elements) ? json.elements : []
  const routes: ReferenceRoute[] = []
  for (const element of elements) {
    if (element?.type === 'way' && Array.isArray(element?.geometry)) {
      const points = pointsFromGeometry(element.geometry)
      if (!isUsableLine(points)) continue
      const tags = element.tags && typeof element.tags === 'object' ? element.tags : {}
      routes.push({
        id: `osm-${element.id}`,
        points,
        kind: classifyCycleway(tags),
        name: typeof tags.name === 'string' ? tags.name : null,
        tags,
        source: 'osm',
      })
      continue
    }
    if (element?.type === 'relation' && Array.isArray(element?.members)) {
      const relTags = element.tags && typeof element.tags === 'object' ? element.tags : {}
      if (relTags.route !== 'bicycle') continue
      const relName = typeof relTags.name === 'string' ? relTags.name : null
      const network = typeof relTags.network === 'string' ? relTags.network : null
      element.members.forEach((member, index) => {
        if (!Array.isArray(member?.geometry)) return
        const points = pointsFromGeometry(member.geometry)
        if (!isUsableLine(points)) return
        const memberRef = member.ref ?? index
        routes.push({
          id: `osm-rel-${element.id}-${memberRef}`,
          points,
          kind: 'route',
          name: relName,
          tags: { ...relTags, role: member.role ?? null, network },
          source: 'osm-route',
        })
      })
    }
  }
  return routes
}

/**
 * Worker/D1 の参照応答（{ routes: [...] }）を描画形式へ直す。D1 行は
 * 幅員・設置側などのタグを持たないため tags は空で、その行は出さない。
 * Overpass 形式（{ elements }）が返る経路（旧プロキシ・直叩き）は従来の
 * パーサへそのまま委譲し、両形式を同じ呼び出しで扱えるようにする。
 */
export function parseBikeInfraRoutes(json: { elements?: unknown; routes?: unknown } | null | undefined) {
  if (!Array.isArray(json?.routes)) return parseOverpassCycleways(json)
  const routes: ReferenceRoute[] = []
  for (const route of json.routes) {
    const points = []
    for (const pair of Array.isArray(route?.points) ? route.points : []) {
      const lat = Number(pair?.[0])
      const lng = Number(pair?.[1])
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue
      points.push([lat, lng] as LatLngTuple)
    }
    if (!isUsableLine(points)) continue
    routes.push({
      id: String(route.id),
      points,
      kind: typeof route.kind === 'string' ? route.kind : 'other',
      name: typeof route.name === 'string' ? route.name : null,
      tags: route.tags && typeof route.tags === 'object' ? route.tags : {},
      source: typeof route.source === 'string' && route.source ? route.source : 'osm',
    })
  }
  return routes
}

function configuredApiEndpoint(env?: BuildEnv) {
  if (env && typeof env.VITE_API_ENDPOINT === 'string' && env.VITE_API_ENDPOINT) return env.VITE_API_ENDPOINT
  try {
    // worker/node環境ではvite/clientのImportMeta拡張が無いためキャストする。
    const value = (import.meta as { env?: Record<string, unknown> }).env?.VITE_API_ENDPOINT
    if (typeof value === 'string' && value) return value
  } catch { /* Plain Node (tests): import.meta.env does not exist. */ }
  return ''
}

/**
 * WorkerプロキシのURLを組み立てる。API未設定(デモモード)ではnullを返し、
 * 呼び出し側はOverpass直叩きに倒す。プロキシはUser-Agent付与・レート制限・
 * CORS解決つきで、ブラウザからOverpassに届かない環境の第一経路である。
 */
export function resolveBikeInfraUrl(bounds: Bounds, detail: string, env?: BuildEnv) {
  const apiEndpoint = configuredApiEndpoint(env)
  if (!apiEndpoint) return null
  const params = new URLSearchParams({
    south: String(bounds.south),
    west: String(bounds.west),
    north: String(bounds.north),
    east: String(bounds.east),
    detail,
  })
  return `${apiEndpoint.replace(/\/+$/, '')}/api/bike-infra?${params}`
}

function throwIfAborted(signal?: AbortSignal | null) {
  if (!signal?.aborted) return
  const error = new Error(t('reference.aborted'))
  error.name = 'AbortError'
  throw error
}

function isUserAbort(signal: AbortSignal | null | undefined, error: unknown) {
  // 結合signalの中止はタイムアウト由来と利用者操作由来が区別できないため、
  // 元signalの状態で判定する。タイムアウト側だけならフォールバックへ倒す。
  return (error as Error)?.name === 'AbortError' && !!signal?.aborted
}

// Workerプロキシへの猶予は直叩きより長めにとる。Worker側が3ミラーを順試行
// するため(8秒×3+余裕)、短いと全ミラー試行前に打ち切ってしまう。
const PROXY_TIMEOUT_MS = 30 * 1000

/**
 * Workerプロキシ経由で取得する。利用者中止のときだけthrowし、それ以外は
 * 判定結果を返す。呼び出し側は rate-limited だけ即投げし(迂回防止)、
 * failed/unreachable のときはOverpass直叩きへ倒す。直叩きも失敗したら
 * プロキシ側のメッセージを優先して投げる(Workerが確認済みの状態のため)。
 */
async function fetchViaProxy(proxyUrl: string, signal?: AbortSignal | null) {
  const timeout = AbortSignal.timeout(PROXY_TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response
  try {
    response = await fetch(proxyUrl, { signal: combined })
  } catch (error) {
    if (isUserAbort(signal, error)) throw error
    return { status: 'unreachable' }
  }
  if (response.status === 429) return { status: 'rate-limited' }
  if (!response.ok) {
    let message = `proxy HTTP ${response.status}`
    try {
      const body = (await response.json()) as { error?: unknown }
      if (typeof body?.error === 'string' && body.error) message = body.error
    } catch { /* エラー本文が読めなくても status で判断する。 */ }
    return { status: 'failed', message }
  }
  try {
    return { status: 'ok', json: (await response.json()) as { elements?: unknown; routes?: unknown; truncated?: unknown } }
  } catch {
    return { status: 'unreachable' }
  }
}

/**
 * 表示範囲のOSM自転車インフラを取得する。reportsには保存しない。
 * キャッシュヒットはネットワークも1秒スロットも消費しない。
 * 失敗(429/オフライン/非OK)はキャッシュしないので次回再試行できる。
 *
 * 取得経路はWorkerプロキシが第一、Overpass直叩きが予備である。
 * プロキシはUser-Agent付与(Overpassの406対策)・レート制限・CORS解決つきで、
 * ブラウザからOverpassに届かない環境でも動く。プロキシの429だけは迂回の
 * ため直叩きに倒さずそのまま投げる。それ以外のプロキシ失敗は直叩きへ倒し、
 * 直叩きも失敗したらプロキシ側のメッセージを優先して投げる。
 */
export async function fetchCycleReference(bounds: Bounds, { signal, zoom, env, endpoints = CYCLE_REFERENCE_OVERPASS_URLS }: { signal?: AbortSignal; zoom: number; env?: BuildEnv; endpoints?: string[] }) {
  throwIfAborted(signal)
  if (!isReferenceBoundsAllowed(bounds, zoom)) {
    throw new RangeError('reference bounds not allowed')
  }
  const detail = getQueryDetail(bounds, zoom)
  const key = referenceCacheKey(bounds, detail)
  const cached = readCache(key)
  if (cached !== undefined) return { routes: cached.routes, cached: true, key, detail, truncated: cached.truncated }

  const proxyUrl = resolveBikeInfraUrl(bounds, detail, env)
  let proxyFailureMessage = null
  if (proxyUrl) {
    throwIfAborted(signal)
    const via = await fetchViaProxy(proxyUrl, signal)
    if (via.status === 'ok') {
      const routes = parseBikeInfraRoutes(via.json)
      const truncated = via.json?.truncated === true
      writeCache(key, routes, truncated)
      return { routes: copyRoutes(routes), cached: false, key, detail, truncated }
    }
    if (via.status === 'rate-limited') throw new Error(t('reference.rateLimited'))
    if (via.status === 'failed') proxyFailureMessage = via.message
    // unreachable/failed: Overpass直叩きへ倒す。
  }

  const query = buildOverpassQuery(bounds, { detail })
  throwIfAborted(signal)
  let lastError = null
  for (const endpoint of endpoints) {
    throwIfAborted(signal)
    const timeout = AbortSignal.timeout(CYCLE_REFERENCE_TIMEOUT_MS)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    let response
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: query }),
        signal: combined,
      })
    } catch (error) {
      // 利用者中止だけ投げ直す。タイムアウト側の中止は次のミラーへ進む。
      if (isUserAbort(signal, error)) throw error
      // 接続拒否・DNS・CORS失敗など。TypeErrorの中身はブラウザ差が大きいので
      // エンドポイント名だけ残す。
      lastError = new Error(t('reference.unreachable', { endpoint }))
      continue
    }
    if (response.status === 429) {
      lastError = new Error(t('reference.rateLimited'))
      continue
    }
    if (response.status === 504 || response.status === 508) {
      lastError = new Error(t('reference.timeout', { status: response.status }))
      continue
    }
    if (!response.ok) {
      lastError = new Error(t('reference.httpFailed', { status: response.status }))
      continue
    }
    let json: { elements?: unknown; routes?: unknown } | null | undefined
    try {
      json = (await response.json()) as typeof json
    } catch {
      lastError = new Error(t('reference.badFormat'))
      continue
    }
    const routes = parseOverpassCycleways(json)
    writeCache(key, routes, false)
    return { routes: copyRoutes(routes), cached: false, key, detail, truncated: false }
  }
  // プロキシ側のメッセージを優先する。Workerが確認済みの状態であり、
  // ミラー名の羅列より原因が伝わるため。
  if (proxyFailureMessage) throw new Error(proxyFailureMessage)
  throw lastError || new Error(t('reference.fetchFailedGeneric'))
}
