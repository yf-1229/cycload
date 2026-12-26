// 自治体等の公開オープンデータ受け皿（テスト用）。
//
// OSMだけでは絶対量が足りないため、CC BY等の公開オープンデータを
// GeoJSONで置いて重ねられるようにする。reportsには保存しない、
// 出典表示・期限付きの参照レイヤーという方針はOSM側と同じ。
//
// 置き場所: public/data/bike-extra.geojson (存在しなくても動く)
// 形式: GeoJSON FeatureCollection。LineString/MultiLineStringのみ描画。
//   properties: { kind, name, source, observed_at }
//   kind未指定は extra 扱い。source未指定は properties.source || '自治体等オープンデータ'。
//
// 東京都例: 東京都オープンデータカタログ「自転車走行空間について」
// (自転車推奨ルート/優先整備区間のSHP)を mapshaper等でGeoJSON化・
// 簡略化してこのファイルに足す。ライセンス表記は各データの利用規約に従う。
// 現時点では空のFeatureCollectionで、OSMのみ表示される。
import { distanceMeters } from './distance.ts'
import { t } from './i18n.ts'
import type { Bounds, GeoJsonFeature, GeoJsonFeatureCollection, LatLngTuple, ReferenceRoute } from './types.ts'

const STATIC_URL = `${import.meta.env?.BASE_URL || '/'}data/bike-extra.geojson`
const STATIC_TTL_MS = 24 * 60 * 60 * 1000

let cache: GeoJsonFeatureCollection | null = null
let fetchedAt = 0
let inFlight: Promise<GeoJsonFeatureCollection> | null = null

function toLatLng(coord: unknown): LatLngTuple | null {
  const pair = coord as (unknown[] | null | undefined)
  const lng = Number(pair?.[0])
  const lat = Number(pair?.[1])
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  return [lat, lng]
}

function lineUsable(points: LatLngTuple[]): boolean {
  if (points.length < 2) return false
  return !points.slice(1).some((point, index) => distanceMeters(points[index], point) > 1000)
}

function featureToRoutes(feature: GeoJsonFeature | null | undefined, index: number, bounds: Bounds | null | undefined): ReferenceRoute[] {
  const geometry = feature?.geometry
  const properties: Record<string, unknown> = feature?.properties && typeof feature.properties === 'object' ? feature.properties : {}
  const lines: unknown[] = []
  const coordinates = geometry?.coordinates as unknown[] | undefined
  if (geometry?.type === 'LineString' && Array.isArray(coordinates)) {
    lines.push(coordinates)
  } else if (geometry?.type === 'MultiLineString' && Array.isArray(coordinates)) {
    for (const line of coordinates) lines.push(line)
  } else {
    return []
  }
  const kind = typeof properties.kind === 'string' && properties.kind ? properties.kind : 'extra'
  const source = typeof properties.source === 'string' && properties.source ? properties.source : t('reference.publicSource')
  const routes: ReferenceRoute[] = []
  lines.forEach((line, lineIndex) => {
    const points = (Array.isArray(line) ? line : []).map(toLatLng).filter((point): point is LatLngTuple => point !== null)
    if (!lineUsable(points)) return
    // 表示範囲外は落とす。範囲判定は簡易bbox交差。
    if (bounds && !lineIntersectsBounds(points, bounds)) return
    routes.push({
      id: `extra-${index}-${lineIndex}`,
      points,
      kind,
      name: typeof properties.name === 'string' ? (properties.name as string) : null,
      tags: properties,
      source,
      observed_at: (properties.observed_at as string | null | undefined) || null,
    })
  })
  return routes
}

function lineIntersectsBounds(points: LatLngTuple[], bounds: Bounds): boolean {
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity
  for (const [lat, lng] of points) {
    if (lat < minLat) minLat = lat
    if (lat > maxLat) maxLat = lat
    if (lng < minLng) minLng = lng
    if (lng > maxLng) maxLng = lng
  }
  return !(maxLat < bounds.south || minLat > bounds.north || maxLng < bounds.west || minLng > bounds.east)
}

async function loadStaticFile({ signal }: { signal?: AbortSignal } = {}): Promise<GeoJsonFeatureCollection> {
  const now = Date.now()
  if (cache && now - fetchedAt < STATIC_TTL_MS) return cache
  if (inFlight) return inFlight
  inFlight = (async () => {
    const res = await fetch(STATIC_URL, { signal })
    // ファイルが無いテスト初期状態は404になる。エラーにせず空扱い。
    if (res.status === 404) return { type: 'FeatureCollection', features: [] }
    if (!res.ok) throw new Error(t('reference.fetchFailed', { status: res.status }))
    return res.json()
  })()
  try {
    const json = await inFlight
    cache = json
    fetchedAt = Date.now()
    return cache
  } finally {
    inFlight = null
  }
}

export function clearStaticReferenceCache() {
  cache = null
  fetchedAt = 0
  inFlight = null
}

/**
 * 静的GeoJSONから表示範囲分だけ返す。ファイル不在・形式不良は空配列。
 * OSM取得失敗とは独立に動かすため、ここではthrowしない。
 */
export async function fetchStaticReference(bounds: Bounds | null | undefined, { signal }: { signal?: AbortSignal } = {}): Promise<ReferenceRoute[]> {
  try {
    const json = await loadStaticFile({ signal })
    const features = Array.isArray(json?.features) ? json.features : []
    return features.flatMap((feature, index) => {
      try {
        return featureToRoutes(feature, index, bounds)
      } catch {
        return []
      }
    })
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error
    return []
  }
}
