import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MutableRefObject } from 'react'
import { createPortal } from 'react-dom'
import HCaptcha from '@hcaptcha/react-hcaptcha'
import { Map as LibreMap, Marker, NavigationControl, Popup, ScaleControl, setWorkerUrl } from 'maplibre-gl'
import type { DataDrivenPropertyValueSpecification, FilterSpecification, GeoJSONSource, LayerSpecification, LngLatLike, Map as MapLibreMap, MapMouseEvent, Marker as MapLibreMarker, PaddingOptions, Popup as MapLibrePopup } from 'maplibre-gl'
import type { Feature, FeatureCollection, Point, Polygon } from 'geojson'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { getRoadPoints } from '../lib/roadGeometry.ts'
import { LONG_PRESS_MS, PRESS_SLOP_PX, classifyPress, clickSuppressed, SUPPRESS_CLICK_MS } from '../lib/press.ts'
import { DIFFICULTY_LEVELS, difficultyInfo } from '../lib/difficulty.ts'
import { formatAgeLabel } from '../lib/freshness.ts'
import { coverageOpacity, reportClusterPoints, reportCoverageCells } from '../lib/reportCoverage.ts'
import { routeDirectionMarks } from '../lib/routeDirection.ts'
import { routeHandlePositions } from '../lib/routeHandles.ts'
import { INFORMATION_CATEGORY_KEYS, ROAD_CATEGORY_KEYS } from '../lib/categories.ts'
import { padBounds } from '../lib/mapBounds.ts'
import { deleteReaction, fetchReactions, getHcaptchaSiteKey, getMapStyleUrl, isApiConfigured, postReaction, type ReactionPostResult } from '../lib/storage.ts'
import { defaultSegment, nearestRoadCandidate, projectOnPolyline, reactionClusterCells, ROAD_SOURCE_LAYERS, segmentFromDrag, segmentLengthMeters, type Projection, type RoadCandidate } from '../lib/roadSegment.ts'
import { reactionSegmentsOverlap, segmentKeyForGeometry, type ReactionEmoji, type ReactionGroup } from '../lib/reactions.ts'
import { readMyReactions, removeMyReaction, saveMyReaction } from '../lib/myReactions.ts'
import { distanceLabel } from '../lib/routeLimits.ts'
import { createDebouncer } from '../lib/debounce.ts'
import { applyDarkMapPaint, DEFAULT_MAP_STYLE_URL, restoreMapPaint } from '../lib/mapStyle.ts'
import { cyclewayKindLabel, describeCyclewayTags, isOsmSource, referenceStyleFor } from '../lib/cycleReference.ts'
import { formatDate, formatDateTime } from '../lib/i18n.ts'
import type { AnyPoint, Bounds, ClusterPoint, LatLng, LatLngTuple, MapStyleLike, PaintOverride, ReferenceRoute, Report, RouteMark, RoutePoint, TranslateFn } from '../lib/types.ts'
import { useI18n } from './I18nProvider.tsx'

// maplibre-gl v6 splits its worker into a sibling chunk. `?worker&url` makes
// Vite emit a self-contained worker, which is the documented Vite setup.
setWorkerUrl(workerUrl)

const DEFAULT_VIEW: { center: [number, number]; zoom: number } = { center: [139.7671, 35.6812], zoom: 13 }
const EMPTY_COLLECTION: FeatureCollection = { type: 'FeatureCollection', features: [] }
// The category-key tables are closed key sets; indexing them with a report's
// free-form slug needs a Record view (type-only alias, same object).
const INFORMATION_KEYS: Record<string, string> = INFORMATION_CATEGORY_KEYS
const ROAD_KEYS: Record<string, string> = ROAD_CATEGORY_KEYS
const REPORT_HIT_LAYERS = ['reference-solid', 'reference-dashed', 'report-line-solid', 'report-line-dash', 'report-point', 'report-info']
// 区間リアクションのタップ対象。報告ヒットが優先され、こちらに落ちるのは報告・情報
// レイヤーに重ならないリアクション線だけ（優先順位は click ハンドラで担保）。
const REACTION_HIT_LAYERS = ['reaction-good', 'reaction-blocked']
const POPUP_FOCUSABLE = 'button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'
const INFORMATION_COLOR = '#19a47d'
// リアクションの絵文字キーから表示グリフへ。仕様で許可される2種のみ。
const REACTION_GLYPHS: Record<ReactionEmoji, string> = { good: '👍', blocked: '✗' }
// Data layers keep their literal colours in both themes: they encode report
// severity, not the UI palette. The dark paint walk therefore skips them.
const APP_LAYER_IDS = new Set([
  'coverage-fill', 'reference-casing', 'reference-solid', 'reference-dashed',
  'report-line-casing', 'report-line-solid', 'report-line-dash',
  'report-cluster', 'report-point-halo', 'report-point', 'report-info-halo', 'report-info',
  'reaction-cluster', 'reaction-good-casing', 'reaction-good',
  'reaction-blocked-casing', 'reaction-blocked', 'reaction-blocked-mark',
  'reaction-draft-casing', 'reaction-draft',
  'selected-road-casing', 'selected-road', 'route-casing', 'route-line', 'road-endpoint',
])

function loadMapView(): { center: [number, number]; zoom: number } {
  try {
    const { lat, lng, zoom } = JSON.parse(localStorage.getItem('cycload_map_view') as string)
    if ([lat, lng, zoom].every(Number.isFinite) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && zoom >= 2 && zoom <= 21) {
      return { center: [lng, lat], zoom }
    }
  } catch { /* Use the default view. */ }
  return DEFAULT_VIEW
}

function webglSupported() {
  try {
    return Boolean(document.createElement('canvas').getContext('webgl2'))
  } catch {
    return false
  }
}

const prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

// The keyboard overlay needs one stable screen position per report. A road
// report's own middle is the same place the previous engine opened its popup
// from, and a point report's coordinate is itself.
function reportAnchor(report: Report): [number, number] | null {
  const points: [number, number][] = getRoadPoints(report)
  if (points.length > 1) {
    let south = Infinity, west = Infinity, north = -Infinity, east = -Infinity
    for (const [lat, lng] of points) {
      if (lat < south) south = lat
      if (lat > north) north = lat
      if (lng < west) west = lng
      if (lng > east) east = lng
    }
    if ([south, west, north, east].every(Number.isFinite)) return [(west + east) / 2, (south + north) / 2] as [number, number]
  }
  const lat = Number(report.start_lat ?? report.lat)
  const lng = Number(report.start_lng ?? report.lng)
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lng, lat] as [number, number] : null
}

function reportLabel(report: Report, t: TranslateFn): string {
  const informationKey = report.category && INFORMATION_KEYS[report.category]
  return report.report_type === 'information'
    ? t('map.reportInfo', { name: report.title || (informationKey ? t(informationKey) : t('nearby.infoFallback')) })
    : t('map.reportRoad', { level: t(difficultyInfo(report.difficulty).labelKey) })
}

function lineCoordinates(points: unknown): [number, number][] {
  if (!Array.isArray(points)) return []
  return points
    .map((point): [number, number] => Array.isArray(point)
      ? [Number(point[1]), Number(point[0])]
      : [Number(point?.lng), Number(point?.lat)])
    .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat))
}

function buildFeatureCollections(reports: Report[]): { lines: FeatureCollection; points: FeatureCollection; information: FeatureCollection } {
  const lines: Feature[] = [], points: Feature[] = [], information: Feature[] = []
  for (const report of reports) {
    if (!report) continue
    if (report.report_type === 'information') {
      const lat = Number(report.lat), lng = Number(report.lng)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
      const radius = 11 + Math.min(6, Math.log2(Number(report.helpful_count || 0) + 1) * 2)
      information.push({ type: 'Feature', properties: { id: String(report.id), radius }, geometry: { type: 'Point', coordinates: [lng, lat] } })
      continue
    }
    const points_: [number, number][] = getRoadPoints(report)
    if (points_.length > 1) {
      lines.push({
        type: 'Feature',
        properties: {
          id: String(report.id),
          color: difficultyInfo(report.difficulty).color,
          confirmed: Number(report.confirmation_count || 0) >= 3,
          level: difficultyInfo(report.difficulty).value,
        },
        geometry: { type: 'LineString', coordinates: points_.map(([lat, lng]): [number, number] => [lng, lat]) },
      })
      continue
    }
    const [lat, lng] = points_[0] || [Number(report.start_lat ?? report.lat), Number(report.start_lng ?? report.lng)]
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    points.push({
      type: 'Feature',
      properties: { id: String(report.id), color: difficultyInfo(report.difficulty).color, level: difficultyInfo(report.difficulty).value },
      geometry: { type: 'Point', coordinates: [lng, lat] },
    })
  }
  return {
    lines: { type: 'FeatureCollection', features: lines },
    points: { type: 'FeatureCollection', features: points },
    information: { type: 'FeatureCollection', features: information },
  }
}

function buildReferenceCollection(routes: ReferenceRoute[]): FeatureCollection {
  const features: Feature[] = []
  for (const route of routes) {
    const coordinates = lineCoordinates(route?.points)
    if (coordinates.length < 2) continue
    const style = referenceStyleFor(route.kind)
    features.push({
      type: 'Feature',
      properties: {
        id: String(route.id),
        color: style.color,
        dashed: Boolean(style.dashArray),
      },
      geometry: { type: 'LineString', coordinates },
    })
  }
  return { type: 'FeatureCollection', features }
}

function buildCoverageCollection(reports: Report[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: reportCoverageCells(reports).map((cell): Feature<Polygon> => ({
      type: 'Feature',
      properties: { opacity: coverageOpacity(cell.count) },
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [cell.west, cell.south], [cell.east, cell.south], [cell.east, cell.north],
          [cell.west, cell.north], [cell.west, cell.south],
        ]],
      },
    })),
  }
}

// F13: below the zoom where a report's own geometry is legible, the same data
// reads as one marker per ~1.1km cell, coloured by its worst level and sized by
// how many reports share it. It is a summary of loaded reports, so it never
// claims a region was surveyed and it disappears the moment lines are readable.
const CLUSTER_MAX_ZOOM = 14
function buildClusterCollection(reports: Report[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: (reportClusterPoints(reports, DIFFICULTY_LEVELS) as ClusterPoint[]).map((point): Feature<Point> => ({
      type: 'Feature',
      properties: { color: point.color, level: point.difficulty, radius: Math.min(22, 7 + 3.2 * Math.log2(point.count + 1)) },
      geometry: { type: 'Point', coordinates: [point.lng, point.lat] },
    })),
  }
}

// 👍区間: 件数が多いほど太く・濃い緑にする（緑系1系統のみ）。色と太さはここで
// 事前計算して properties に載せる（式評価より安く、ダークモード対象外の data 色なので固定値でよい）。
const GOOD_RAMP: [number, string][] = [[20, '#15803d'], [8, '#16a34a'], [3, '#22c55e'], [0, '#4ade80']]
function goodStyle(count: number): { color: string; width: number } {
  const color = GOOD_RAMP.find(([min]) => count >= min)?.[1] ?? '#4ade80'
  return { color, width: Math.min(10, 4 + 1.6 * Math.log2(count + 1)) }
}

// ✗区間: 直近30日の件数を主表示にするため recent_count で濃さを分ける。古い✗だけの
// 区間は薄く細く（誰かが改めて押せば濃くなる）。色は黒〜濃い赤で 👍 の緑と混同させない。
function blockedStyle(recentCount: number): { color: string; width: number; opacity: number } {
  return recentCount > 0
    ? { color: '#991b1b', width: 6, opacity: 0.95 }
    : { color: '#3f3f46', width: 4, opacity: 0.4 }
}

function buildReactionCollection(groups: ReactionGroup[], emoji: string, myReactions: Record<string, ReactionEmoji>): FeatureCollection {
  const features: Feature[] = []
  for (const group of groups) {
    if (!group || group.emoji !== emoji) continue
    const coordinates = lineCoordinates(group.geometry)
    if (coordinates.length < 2) continue
    const count = Math.max(0, Math.round(Number(group.count) || 0))
    const recent = Math.max(0, Math.round(Number(group.recent_count) || 0))
    const style = emoji === 'good' ? goodStyle(count) : blockedStyle(recent)
    features.push({
      type: 'Feature',
      properties: {
        segment_key: String(group.segment_key),
        count,
        recent_count: recent,
        color: style.color,
        width: style.width,
        opacity: 'opacity' in style ? style.opacity : 1,
        my: myReactions[group.segment_key] ?? '',
      },
      geometry: { type: 'LineString', coordinates },
    })
  }
  return { type: 'FeatureCollection', features }
}

// 低ズーム（11〜13）の👍集計円。約1.1kmセル・👍のみ（✗は安全情報であって人気ではない）。
function buildReactionClusterCollection(groups: ReactionGroup[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: reactionClusterCells(groups).map((cell): Feature<Point> => ({
      type: 'Feature',
      properties: { count: cell.count, radius: cell.radius },
      geometry: { type: 'Point', coordinates: [cell.lng, cell.lat] },
    })),
  }
}

function buildRouteCollection(routeLine: unknown): FeatureCollection {
  const coordinates = lineCoordinates(routeLine)
  return coordinates.length > 1
    ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }] }
    : EMPTY_COLLECTION
}

// A road report is a stretch, not a trip: both of its ends get the same small
// ring. Start and goal — the ink discs — belong to the route planner's numbered
// points, and drawing them here made a posted road look like a planned ride.
function buildEndpointCollection(points: AnyPoint[] | null | undefined): FeatureCollection {
  const features: Feature[] = []
  const candidates = (points?.length ?? 0) > 1 ? [points?.[0], points?.at(-1)] : points?.slice(0, 1) || []
  for (const point of candidates) {
    const { lat, lng } = (point ?? {}) as { lat?: unknown; lng?: unknown }
    if (!point || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) continue
    features.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [Number(lng), Number(lat)] } })
  }
  return { type: 'FeatureCollection', features }
}

// The style is installed once, in paint order, and every later effect only
// replaces source data. Without a fixed order here a layer toggled on later
// (coverage, reference) would paint above the reports it is meant to sit under.
function installLayers(map: MapLibreMap) {
  if (!map.isStyleLoaded() || map.getLayer('report-line-solid')) return
  const addSource = (id: string) => { if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY_COLLECTION }) }
  const addLayer = (layer: LayerSpecification) => { if (!map.getLayer(layer.id)) map.addLayer(layer) }
  ;['coverage', 'reference', 'report-clusters', 'report-lines', 'report-points', 'report-info', 'reaction-clusters', 'reaction-good', 'reaction-blocked', 'reaction-draft', 'selected-road', 'route', 'route-endpoints'].forEach(addSource)
  addLayer({
    id: 'coverage-fill', type: 'fill', source: 'coverage',
    layout: { visibility: 'none' },
    paint: { 'fill-color': '#334155', 'fill-opacity': ['get', 'opacity'], 'fill-antialias': false },
  })
  addLayer({
    id: 'report-cluster', type: 'circle', source: 'report-clusters', maxzoom: CLUSTER_MAX_ZOOM,
    paint: {
      'circle-radius': ['get', 'radius'],
      'circle-color': ['get', 'color'],
      'circle-opacity': 0.85,
      'circle-stroke-color': '#fff',
      'circle-stroke-width': 2,
    },
  })
  addLayer({
    id: 'reference-casing', type: 'line', source: 'reference',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#fff', 'line-width': 10, 'line-opacity': 0.9 },
  })
  addLayer({
    id: 'reference-solid', type: 'line', source: 'reference', filter: ['==', ['get', 'dashed'], false],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 6, 'line-opacity': 0.9 },
  })
  addLayer({
    id: 'reference-dashed', type: 'line', source: 'reference', filter: ['==', ['get', 'dashed'], true],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 6, 'line-opacity': 0.9, 'line-dasharray': [1.3, 1.15] },
  })
  addLayer({
    id: 'report-line-casing', type: 'line', source: 'report-lines',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#fff', 'line-width': 13, 'line-opacity': 0.95 },
  })
  addLayer({
    id: 'report-line-solid', type: 'line', source: 'report-lines', filter: ['==', ['get', 'confirmed'], true],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 8 },
  })
  addLayer({
    id: 'report-line-dash', type: 'line', source: 'report-lines', filter: ['!=', ['get', 'confirmed'], true],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 8, 'line-dasharray': [1.25, 1] },
  })
  addLayer({
    id: 'report-point-halo', type: 'circle', source: 'report-points',
    paint: { 'circle-radius': 13, 'circle-color': '#fff', 'circle-opacity': 0.95 },
  })
  addLayer({
    id: 'report-point', type: 'circle', source: 'report-points',
    paint: { 'circle-radius': 9, 'circle-color': ['get', 'color'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 },
  })
  addLayer({
    id: 'report-info-halo', type: 'circle', source: 'report-info',
    paint: { 'circle-radius': ['+', ['get', 'radius'], 4], 'circle-color': '#fff', 'circle-opacity': 0.95 },
  })
  addLayer({
    id: 'report-info', type: 'circle', source: 'report-info',
    paint: { 'circle-radius': ['get', 'radius'], 'circle-color': INFORMATION_COLOR, 'circle-stroke-color': '#07543e', 'circle-stroke-width': 4 },
  })
  // リアクション層は報告レイヤーの上・ルート線の下に置く（既存の「coverage → reference
  // → reports → road preview → route」順を壊さない）。低ズームでは集計円のみ、14以上で区間線。
  addLayer({
    id: 'reaction-cluster', type: 'circle', source: 'reaction-clusters', maxzoom: CLUSTER_MAX_ZOOM,
    paint: {
      'circle-radius': ['get', 'radius'],
      'circle-color': '#22c55e',
      'circle-opacity': 0.75,
      'circle-stroke-color': '#fff',
      'circle-stroke-width': 2,
    },
  })
  addLayer({
    id: 'reaction-good-casing', type: 'line', source: 'reaction-good', minzoom: 14,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#fff', 'line-width': ['+', ['get', 'width'], 3], 'line-opacity': 0.9 },
  })
  addLayer({
    id: 'reaction-good', type: 'line', source: 'reaction-good', minzoom: 14,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] },
  })
  addLayer({
    id: 'reaction-blocked-casing', type: 'line', source: 'reaction-blocked', minzoom: 14,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#fff', 'line-width': ['+', ['get', 'width'], 3], 'line-opacity': 0.7 },
  })
  addLayer({
    id: 'reaction-blocked', type: 'line', source: 'reaction-blocked', minzoom: 14,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-opacity': ['get', 'opacity'],
      'line-dasharray': [1.4, 1],
    },
  })
  // ✗マークは線に沿って繰り返すシンボル。ベースマップの glyphs（Noto Sans 系）に
  // U+2717 が含まれる前提で、別スタイルで欠けても線が消えるだけで済む種類の劣化。
  addLayer({
    id: 'reaction-blocked-mark', type: 'symbol', source: 'reaction-blocked', minzoom: 14,
    layout: {
      'text-field': '✗',
      'text-size': 13,
      'text-font': ['Noto Sans Bold', 'Noto Sans Regular'],
      'symbol-placement': 'line',
      'text-allow-overlap': true,
      'symbol-spacing': 220,
    },
    paint: { 'text-color': '#991b1b', 'text-halo-color': '#fff', 'text-halo-width': 1.5, 'text-opacity': ['get', 'opacity'] },
  })
  // 長押し〜ドラッグ中の区間ハイライト。色は採用時の 👍 緑で「育っている」見た目にする。
  addLayer({
    id: 'reaction-draft-casing', type: 'line', source: 'reaction-draft',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#fff', 'line-width': 11, 'line-opacity': 0.95 },
  })
  addLayer({
    id: 'reaction-draft', type: 'line', source: 'reaction-draft',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#22c55e', 'line-width': 7, 'line-opacity': 0.95 },
  })
  // #65: the chosen stretch got a pale casing like the route line, so it no
  // longer reads as one of the grey report lines underneath it.
  addLayer({
    id: 'selected-road-casing', type: 'line', source: 'selected-road',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#fff', 'line-width': 11, 'line-opacity': 0.95 },
  })
  addLayer({
    id: 'selected-road', type: 'line', source: 'selected-road',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#525252', 'line-width': 7, 'line-opacity': 0.9 },
  })
  addLayer({
    id: 'route-casing', type: 'line', source: 'route',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#fff', 'line-width': 12, 'line-opacity': 0.95 },
  })
  addLayer({
    id: 'route-line', type: 'line', source: 'route',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#0a0a0a', 'line-width': 7, 'line-opacity': 0.95 },
  })
  addLayer({
    id: 'road-endpoint', type: 'circle', source: 'route-endpoints',
    paint: { 'circle-radius': 5, 'circle-color': '#fff', 'circle-stroke-color': '#0a0a0a', 'circle-stroke-width': 2 },
  })
}

function focusFirstPopupControl(host: HTMLElement): boolean {
  const target = [...host.querySelectorAll<HTMLElement>(POPUP_FOCUSABLE)].find((node) => node.getClientRects().length)
  target?.focus()
  return Boolean(target)
}

// Reference lines are a data reading with their attribution, not a report: the
// popup keeps the source and fetch time every time one is opened.
function ReferenceDetails({ tags }: { tags: Record<string, unknown> }) {
  const { language, t } = useI18n()
  const { width, sides, direction } = describeCyclewayTags(tags, language)
  if (!width && !sides && !direction) return null
  return <div className="road-reasons">
    {width && <span>{t('map.width', { value: width })}</span>}
    {sides && <span>{sides}</span>}
    {direction && <span>{direction}</span>}
  </div>
}

function sourceAttribution(route: ReferenceRoute, t: TranslateFn): string {
  if (route?.source && !isOsmSource(route.source)) return t('map.attributionSource', { source: route.source })
  return t('map.osmAttribution')
}

function sourceDescription(route: ReferenceRoute, t: TranslateFn): string {
  if (route?.source && !isOsmSource(route.source)) return t('map.sourcePublic')
  if (route?.kind === 'route') return t('map.sourceRoute')
  return t('map.sourceTags')
}

function ReferencePopup({ route, fetchedAt }: { route: ReferenceRoute; fetchedAt: number | null }) {
  const { language, t } = useI18n()
  const fetchedLabel = fetchedAt ? formatDateTime(fetchedAt, language) : ''
  return <div className="popup-content">
    <div className="info-category">{t('map.referenceTest', { kind: cyclewayKindLabel(route.kind, language) })}</div>
    {route.name && <strong>{route.name}</strong>}
    <ReferenceDetails tags={route.tags} />
    <p>{sourceDescription(route, t)}{t('map.referenceCheck')}</p>
    <div className="popup-date">{sourceAttribution(route, t)}{fetchedLabel && <span>{t('map.fetched', { when: fetchedLabel })}</span>}</div>
  </div>
}

// A live region only announces what changes inside it after the region itself is
// in the DOM, so the popup's status regions exist while it is open and only
// their contents change afterwards. They are not rendered for closed reports,
// which keeps a full viewport from holding hundreds of live regions.
function FlagButton({ id, onFlag, popupOpen }: { id: string | number; onFlag: (id: string | number, reason: string) => unknown; popupOpen: boolean }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false), [sent, setSent] = useState(false), [error, setError] = useState('')
  const reasonsId = useId(), triggerRef = useRef<HTMLButtonElement | null>(null), reasonsRef = useRef<HTMLDivElement | null>(null), sentRef = useRef<HTMLSpanElement | null>(null), firstRun = useRef(true)
  async function send(reason: string) { try { await onFlag(id, reason); setSent(true); setOpen(false) } catch (e) { setError((e as Error).message) } }
  // Focus moves to whatever takes the trigger's place: the first reason on open,
  // the trigger again on 戻る, the sent message once a reason is used. The first
  // run is skipped so opening a popup leaves focus on its first action.
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return }
    if (open) reasonsRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    else if (sent) sentRef.current?.focus()
    else triggerRef.current?.focus()
  }, [open, sent])
  return <div className="flag-area" onClick={(event) => event.stopPropagation()}>
    {popupOpen && <span className="flag-sent" role="status" aria-live="polite" tabIndex={-1} ref={sentRef}>{sent ? t('map.flagSent') : ''}</span>}
    {sent || <>
      {!open && <button className="flag-button" ref={triggerRef} aria-controls={reasonsId} onClick={() => setOpen(true)}>{t('map.flag')}</button>}
      <div className="flag-reasons" id={reasonsId} ref={reasonsRef}>
        {open && [t('map.flagFalse'), t('map.flagWrongPlace'), t('map.flagInappropriate'), t('map.flagPersonal'), t('map.flagDuplicate')].map((reason) => <button key={reason} onClick={() => send(reason)}>{reason}</button>)}
        {open && <button onClick={() => setOpen(false)}>{t('common.back')}</button>}
      </div>
    </>}
    {error && <span role="alert">{error}</span>}
  </div>
}

function HelpfulButton({ report, onHelpful, popupOpen }: { report: Report; onHelpful: (id: string | number) => unknown; popupOpen: boolean }) {
  const { t } = useI18n()
  const [sent, setSent] = useState(false), [error, setError] = useState('')
  async function send() { try { await onHelpful(report.id); setSent(true) } catch (e) { setError((e as Error).message) } }
  return <div className="helpful-area" role={popupOpen ? 'status' : undefined} aria-live={popupOpen ? 'polite' : undefined}>
    <button className={sent ? 'helpful-button sent' : 'helpful-button'} onClick={send} disabled={sent}>{t('map.helpful', { count: Number(report.helpful_count || 0) })}</button>
    {error && <span role="alert">{error}</span>}
  </div>
}

function ConfirmButton({ report, onConfirm, popupOpen }: { report: Report; onConfirm: (id: string | number) => unknown; popupOpen: boolean }) {
  const { t } = useI18n()
  const [status, setStatus] = useState('idle'), [error, setError] = useState('')
  async function confirm() { setStatus('checking'); try { await onConfirm(report.id); setStatus('sent') } catch (e) { setError((e as Error).message); setStatus('idle') } }
  const count = Number(report.confirmation_count || 0)
  // A 快適 report is not something you vouch 「この情報どおり」 for; the verb
  // follows the level, so the button asks a question the rider can answer.
  const comfortable = Number(report.average_difficulty ?? report.difficulty) === 0
  return <div className="confirmation" role={popupOpen ? 'status' : undefined} aria-live={popupOpen ? 'polite' : undefined}>
    <strong>{count >= 3 ? t('map.confirmed') : t('map.unconfirmed')}{t('map.confirmationOf', { count })}</strong>
    <button onClick={confirm} disabled={status !== 'idle'}>{status === 'checking' ? t('map.checking') : status === 'sent' ? t('map.confirmedSent') : comfortable ? t('map.stillComfortable') : t('map.stillTrue')}</button>
    {error && <span role="alert">{error}</span>}
  </div>
}

function ReportDetails({ report, onFlag, onHelpful, onConfirm, popupOpen }: {
  report: Report
  onFlag: (id: string | number, reason: string) => unknown
  onHelpful: (id: string | number) => unknown
  onConfirm: (id: string | number) => unknown
  popupOpen: boolean
}) {
  const { language, t } = useI18n()
  const date = report.created_at ? formatDate(report.created_at, language) : ''
  const items = report.source_reports || [report]
  const level = difficultyInfo(report.average_difficulty ?? report.difficulty)
  const confirmationReport = { ...items[0], confirmation_count: report.confirmation_count ?? items[0].confirmation_count }
  const roadCategories = [...new Set(items.map((item) => ROAD_KEYS[item.category as string] && t(ROAD_KEYS[item.category as string])).filter(Boolean))]
  const shown = Number(report.average_difficulty ?? report.difficulty)
  const recent = Number(report.recent_average)
  const recentLevel = report.is_aggregated && Number.isFinite(recent) && Math.abs(recent - shown) >= 2 ? difficultyInfo(recent) : null
  const lastConfirmedAge = formatAgeLabel(report.last_confirmed_at ?? items[0].last_confirmed_at, undefined, language)
  return <div className="popup-content">
    {report.report_type === 'information' ? <>
      <div className="info-category">{INFORMATION_KEYS[report.category as string] ? t(INFORMATION_KEYS[report.category as string]) : t('nearby.infoFallback')}</div>
      <strong>{report.title || (INFORMATION_KEYS[report.category as string] ? t(INFORMATION_KEYS[report.category as string]) : t('nearby.infoFallback'))}</strong>
      {report.description && <p>{report.description}</p>}
      <HelpfulButton report={report} onHelpful={onHelpful} popupOpen={popupOpen} />
    </> : <>
      <div className="popup-difficulty">{t(level.labelKey)}<small>{t(level.descriptionKey)}</small></div>
      {recentLevel && <div className="popup-recent">{t('map.recent', { level: t(recentLevel.labelKey) })}</div>}
      {roadCategories.length > 0 && <div className="road-reasons">{roadCategories.map((category) => <span key={category}>{category}</span>)}</div>}
      {items.length === 1 && report.description && <p className="popup-description">{report.description}</p>}
      {items.length > 1 && <>
        <div className="popup-meta">{t('map.stretchCount', { count: items.length })}</div>
        <ul className="report-list">{items.map((item) => <li key={item.id}>
          <span>{formatDate(item.created_at as string, language)}・{t(difficultyInfo(item.difficulty).labelKey)}</span>
          {item.description && <small>{item.description}</small>}
          <FlagButton id={item.id} onFlag={onFlag} popupOpen={popupOpen} />
        </li>)}</ul>
      </>}
    </>}
    {/* Said outside the confirm button's live region, so confirming does not
        re-announce the rule; the count and the model are the two facts a rider
        needs to know what vouching for this line does. */}
    {report.report_type !== 'information' && <p className="popup-confirm-model">{t('map.confirmModel')}</p>}
    <ConfirmButton report={confirmationReport} onConfirm={onConfirm} popupOpen={popupOpen} />
    {items.length === 1 && <FlagButton id={items[0].id} onFlag={onFlag} popupOpen={popupOpen} />}
    {date && <div className="popup-date">{t('map.postedAt', { date })}</div>}
    {lastConfirmedAge && <div className="popup-date">{t('map.lastConfirmed', { age: lastConfirmedAge })}</div>}
  </div>
}

// 区間タップのポップアップ。タップした区間に重なる 👍/✗ 両グループの件数と直近30日を
// 出し、「自分も👍」「✗」「取り消す」を置く。投稿は長押しピッカーと同じ submit 経路へ流す。
function ReactionPopup({ good, blocked, myEmoji, busy, onReact, onCancel }: {
  good: ReactionGroup | null
  blocked: ReactionGroup | null
  myEmoji: ReactionEmoji | null
  busy: boolean
  onReact: (emoji: ReactionEmoji) => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  const countLine = (group: ReactionGroup | null, key: string) => group
    ? <span>{t(key, { count: group.count })}<small>{t('reaction.popup.recent', { count: group.recent_count })}</small></span>
    : null
  return <div className="popup-content">
    <div className="info-category">{t('reaction.popup.title')}</div>
    <div className="reaction-counts">
      {countLine(good, 'reaction.popup.goodCount')}
      {countLine(blocked, 'reaction.popup.blockedCount')}
    </div>
    <div className="reaction-actions">
      <button type="button" className="reaction-action" onClick={() => onReact('good')} disabled={busy} aria-pressed={myEmoji === 'good'}>{t('reaction.popup.addGood')}</button>
      <button type="button" className="reaction-action" onClick={() => onReact('blocked')} disabled={busy} aria-pressed={myEmoji === 'blocked'}>{t('reaction.popup.addBlocked')}</button>
      {myEmoji && <button type="button" className="reaction-action cancel" onClick={onCancel} disabled={busy}>{t('reaction.popup.cancel')}</button>}
      {busy && <span role="status">{t('reaction.popup.sending')}</span>}
    </div>
  </div>
}

// The App still speaks the three map operations it used with Leaflet; this
// facade is the whole surface MapView hands out through mapRef.
interface MapFacade {
  fitBounds: (points: unknown, options?: { maxZoom?: number; animate?: boolean; padding?: PaddingOptions | null }) => void
  flyTo: (point: [number, number], zoom: number) => void
  getZoom: () => number
}

interface MapApi {
  closePopup: () => void
  focusReport: (id: string | number) => boolean
}

interface PopupState {
  type: 'report' | 'reference' | 'reaction'
  id: string
  host: HTMLDivElement
  fromKeyboard: boolean
  focus: boolean
}

// 長押し→ドラッグ→離す で開く絵文字ピッカーの状態。captcha は 428 captcha_required 後の
// 再送導線（既存 hCaptcha の流儀）で、pendingEmoji を token 取得後に再送する。
interface PickerState {
  lngLat: [number, number]
  segment: LatLngTuple[]
  segmentKey: string
  myEmoji: ReactionEmoji | null
  pendingEmoji: ReactionEmoji
  captcha: boolean
  token: string
  busy: boolean
}

interface PopupEntry extends PopupState {
  popup: MapLibrePopup
}

type BoundsPayload = Bounds & { zoom: number; center: LatLng }

interface MapCallbacks {
  onMapClick?: (point: LatLng) => void
  onBoundsChange?: (bounds: BoundsPayload) => void
  onMoveRoutePoint?: (index: number, point: LatLng, marker: { setLatLng: (point: LatLng) => void }) => void
  onRouteHandleDrop?: (point: LatLng, near: LatLng) => void
  onFlag?: (id: string | number, reason: string) => unknown
  onHelpful?: (id: string | number) => unknown
  onConfirm?: (id: string | number) => unknown
  onReactionsChange?: (groups: ReactionGroup[]) => void
  onReactionsMutated?: () => void
}

interface MapViewProps {
  mapRef: MutableRefObject<MapFacade | null>
  reports: Report[]
  isAddingMode: boolean
  mapClicks?: boolean
  onMapClick?: (point: LatLng) => void
  onBoundsChange?: (bounds: BoundsPayload) => void
  selectedPoints?: AnyPoint[] | null
  selectedRoad?: unknown
  routePoints?: RoutePoint[]
  routeLine?: unknown
  routeComplete?: boolean
  onMoveRoutePoint?: MapCallbacks['onMoveRoutePoint']
  routeHandles?: boolean
  onRouteHandleDrop?: (point: LatLng, near: LatLng) => void
  onFlag?: (id: string | number, reason: string) => unknown
  onHelpful?: (id: string | number) => unknown
  onConfirm?: (id: string | number) => unknown
  referenceRoutes?: ReferenceRoute[]
  referenceFetchedAt?: number | null
  showReference?: boolean
  showCoverage?: boolean
  mapApiRef?: MutableRefObject<MapApi | null>
  hiddenLevels?: number[]
  // --- 道のリアクション（👍/✗）。すべて省略可: 渡さない場合 MapView が自分で
  // fetchReactions/postReaction/deleteReaction を呼び、onReactionsChange で結果を通知する。
  // App 側がデータを握る場合（次便の配線）は reactionGroups を渡すと内部取得をせず、
  // post/delete 後は onReactionsMutated を呼ぶので App が再取得できる。
  reactionsEnabled?: boolean
  reactionGroups?: ReactionGroup[]
  onReactionsChange?: (groups: ReactionGroup[]) => void
  onReactionsMutated?: () => void
  onPostReaction?: (emoji: ReactionEmoji, geometry: LatLngTuple[], hcaptchaToken?: string) => Promise<ReactionPostResult>
  onDeleteReaction?: (segmentKey: string) => Promise<unknown>
}

export default function MapView({
  mapRef, reports, isAddingMode, mapClicks = true, onMapClick, onBoundsChange,
  selectedPoints, selectedRoad, routePoints = [], routeLine = [], routeComplete,
  onMoveRoutePoint, routeHandles = false, onRouteHandleDrop, onFlag, onHelpful, onConfirm,
  referenceRoutes = [], referenceFetchedAt = null, showReference = false, showCoverage = false, mapApiRef,
  hiddenLevels = [],
  reactionsEnabled = true, reactionGroups, onReactionsChange, onReactionsMutated, onPostReaction, onDeleteReaction,
}: MapViewProps) {
  const { language, t } = useI18n()
  const [initialView] = useState(loadMapView)
  const [map, setMap] = useState<MapLibreMap | null>(null)
  const [status, setStatus] = useState<'loading' | 'unsupported' | 'failed' | 'ready'>(() => (webglSupported() ? 'loading' : 'unsupported'))
  const [popup, setPopup] = useState<PopupState | null>(null)
  // #74: a facade flyTo (a search jump) shows a small loading chip until the
  // map goes idle, so the wait for tiles is visible without blocking the map.
  const [flying, setFlying] = useState(false)
  const flyChipTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const flyChipIdleRef = useRef<(() => void) | null>(null)
  // Keyboard placement: a crosshair at the map's centre turns the arrow keys
  // into panning and Enter into a placement, so nothing about posting or
  // drawing a route depends on being able to hit a road with a pointer.
  const [crosshair, setCrosshair] = useState(false)
  const crosshairId = useId()
  const crosshairButtonRef = useRef<HTMLButtonElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const popupRef = useRef<PopupEntry | null>(null)
  const liveMapRef = useRef<MapLibreMap | null>(null)
  const darkPaintRef = useRef<PaintOverride[] | null>(null)
  // Once the rider has opened the attribution disclosure themselves, nothing
  // may collapse it again under them (#56).
  const attributionTouchedRef = useRef(false)
  const reportButtons = useRef(new Map<string, HTMLButtonElement>())

  // --- 道のリアクション（👍/✗）の状態 ---
  // reactionGroups を App が渡さない場合だけ内部で取得する（単体でも動く設計）。
  const groupsProvided = reactionGroups !== undefined
  const [internalGroups, setInternalGroups] = useState<ReactionGroup[]>([])
  const groups = reactionGroups ?? internalGroups
  const [myReactions, setMyReactions] = useState<Record<string, ReactionEmoji>>(() => readMyReactions())
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [pickerPos, setPickerPos] = useState<{ x: number; y: number } | null>(null)
  const [draft, setDraft] = useState<{ segment: LatLngTuple[]; screen: [number, number]; moved: boolean } | null>(null)
  const [toast, setToast] = useState('')
  const [reactionBusy, setReactionBusy] = useState(false)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const boundsRef = useRef<Bounds | null>(null)
  const badgeElements = useRef(new Map<string, HTMLSpanElement>())
  const pickerRef = useRef<PickerState | null>(null)
  const captchaRef = useRef<HCaptcha>(null)
  // Remote configuration (/api/health features), not a build-time constant, so a
  // deploy without VITE_HCAPTCHA_SITE_KEY still works. null until resolved and on
  // failure — the 428 path below re-reads it (the shared promise is cached) and
  // fails closed, and the picker renders the missing-key message, never a
  // skipped captcha. Demo mode resolves null and needs no captcha.
  const [captchaSiteKey, setCaptchaSiteKey] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    getHcaptchaSiteKey().then((key) => { if (!cancelled) setCaptchaSiteKey(key) }).catch(() => { if (!cancelled) setCaptchaSiteKey(null) })
    return () => { cancelled = true }
  }, [])

  // Callbacks reach imperative listeners through refs: a listener torn down and
  // re-attached because `reports` refreshed, or because App re-rendered while a
  // finger was down, is how a placement used to be dropped mid-press.
  const callbacks = useRef<MapCallbacks>({})
  const reportsRef = useRef<Report[]>(reports)
  const referenceRef = useRef<ReferenceRoute[]>(referenceRoutes)
  const openReportRef = useRef<((report: Report, lngLat: LngLatLike, options?: { fromKeyboard?: boolean; focus?: boolean }) => boolean) | null>(null)
  const closePopupRef = useRef<((restoreFocus?: boolean) => void) | null>(null)
  const isAddingRef = useRef(isAddingMode)
  const mapClicksRef = useRef(mapClicks)
  const reactionsEnabledRef = useRef(reactionsEnabled)
  const myReactionsRef = useRef(myReactions)
  callbacks.current = { onMapClick, onBoundsChange, onMoveRoutePoint, onRouteHandleDrop, onFlag, onHelpful, onConfirm, onReactionsChange, onReactionsMutated }
  reportsRef.current = reports
  referenceRef.current = referenceRoutes
  isAddingRef.current = isAddingMode
  mapClicksRef.current = mapClicks
  reactionsEnabledRef.current = reactionsEnabled
  myReactionsRef.current = myReactions

  const reportData = useMemo(() => buildFeatureCollections(reports), [reports])
  const referenceData = useMemo(() => buildReferenceCollection(referenceRoutes), [referenceRoutes])
  const coverageData = useMemo(() => buildCoverageCollection(reports), [reports])
  const clusterData = useMemo(() => buildClusterCollection(reports), [reports])
  const routeData = useMemo(() => buildRouteCollection(routeLine), [routeLine])
  const roadData = useMemo(() => buildRouteCollection(selectedRoad), [selectedRoad])
  const endpointData = useMemo(() => buildEndpointCollection(selectedPoints), [selectedPoints])
  const anchors = useMemo(() => {
    const map_ = new Map<string, [number, number]>()
    for (const report of reports) {
      const anchor = reportAnchor(report)
      if (anchor) map_.set(String(report.id), anchor)
    }
    return map_
  }, [reports])

  const goodData = useMemo(() => buildReactionCollection(groups, 'good', myReactions), [groups, myReactions])
  const blockedData = useMemo(() => buildReactionCollection(groups, 'blocked', myReactions), [groups, myReactions])
  const reactionClusterData = useMemo(() => buildReactionClusterCollection(groups), [groups])
  const draftData = useMemo(() => buildRouteCollection(draft?.segment ?? []), [draft])

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast(message)
    toastTimerRef.current = setTimeout(() => setToast(''), 2600)
  }, [])

  // 投稿・取り消し後の再取得。App が reactionGroups を握る場合は内部取得せず
  // onReactionsMutated を呼んで App 側の再取得に任せる。
  const refreshReactions = useCallback(async () => {
    if (groupsProvided) { callbacks.current.onReactionsMutated?.(); return }
    try {
      const page = await fetchReactions(boundsRef.current ?? undefined)
      setInternalGroups(page.reactions)
      callbacks.current.onReactionsChange?.(page.reactions)
    } catch { /* 失敗時は次のパンで拾う */ }
  }, [groupsProvided])

  // 表示中タイルの道路フィーチャ（source-layer が transportation/road）にスナップする。
  // 押した点の 50m 以内に道路がなければ null（ヒント表示になる）。
  const snapRoadAtPoint = useCallback((clientX: number, clientY: number) => {
    if (!map || liveMapRef.current !== map) return null
    const rect = map.getContainer().getBoundingClientRect()
    const x = clientX - rect.left, y = clientY - rect.top
    const pad = 28
    const candidates: RoadCandidate[] = []
    for (const feature of map.queryRenderedFeatures([[x - pad, y - pad], [x + pad, y + pad]])) {
      const sourceLayer = String((feature as { sourceLayer?: unknown }).sourceLayer ?? '')
      if (!ROAD_SOURCE_LAYERS.has(sourceLayer)) continue
      const geometry = feature.geometry as { type?: string; coordinates?: unknown } | undefined
      if (!geometry) continue
      const toLatLng = (line: unknown): LatLngTuple[] => Array.isArray(line)
        ? line.map((pair): LatLngTuple => [Number((pair as number[])[1]), Number((pair as number[])[0])])
        : []
      if (geometry.type === 'LineString') candidates.push({ geometry: toLatLng(geometry.coordinates), properties: (feature.properties ?? {}) as Record<string, unknown> })
      else if (geometry.type === 'MultiLineString' && Array.isArray(geometry.coordinates)) {
        for (const line of geometry.coordinates) candidates.push({ geometry: toLatLng(line), properties: (feature.properties ?? {}) as Record<string, unknown> })
      }
    }
    const lngLat = map.unproject([x, y] as [number, number])
    const snap = nearestRoadCandidate([lngLat.lat, lngLat.lng], candidates.filter((candidate) => candidate.geometry.length >= 2))
    return { lngLat: { lat: lngLat.lat, lng: lngLat.lng }, snap }
  }, [map])

  const openPickerForSegment = useCallback((segment: LatLngTuple[], anchor: [number, number]) => {
    const key = segmentKeyForGeometry(segment)
    if (!key) { showToast(t('reaction.toast.error')); return }
    const next: PickerState = {
      lngLat: anchor,
      segment,
      segmentKey: key,
      myEmoji: myReactionsRef.current[key] ?? null,
      pendingEmoji: 'good',
      captcha: false,
      token: '',
      busy: false,
    }
    pickerRef.current = next
    setPicker(next)
  }, [showToast, t])

  // ピッカー・ポップアップ共通の投稿経路。同じ絵文字なら取り消し、別なら付け替え。
  // 428 captcha_required はピッカーを開いて hCaptcha → 再送に回す。
  const submitReaction = useCallback(async (emoji: ReactionEmoji, geometry: LatLngTuple[], anchor: [number, number], token = '') => {
    const key = segmentKeyForGeometry(geometry)
    if (!key) { showToast(t('reaction.toast.error')); return }
    const mine = myReactionsRef.current[key] ?? null
    setPicker((current) => (current && current.segmentKey === key ? { ...current, busy: true } : current))
    try {
      if (mine === emoji) {
        await (onDeleteReaction ?? deleteReaction)(key)
        setMyReactions(removeMyReaction(key))
        showToast(t('reaction.toast.cancelled'))
      } else {
        await (onPostReaction ?? ((emoji_, geometry_, hcaptchaToken_) => postReaction(emoji_, geometry_, hcaptchaToken_ ?? '')))(emoji, geometry, token)
        setMyReactions(saveMyReaction(key, emoji))
        showToast(t(mine ? 'reaction.toast.swapped' : emoji === 'good' ? 'reaction.toast.good' : 'reaction.toast.blocked'))
      }
      pickerRef.current = null
      setPicker(null)
      await refreshReactions()
    } catch (error) {
      if (Boolean((error as { captchaRequired?: boolean })?.captchaRequired)) {
        // The key arrives asynchronously; re-read it here (the promise is shared
        // and cached) so a still-pending lookup fails closed instead of skipping.
        const siteKey = captchaSiteKey ?? await getHcaptchaSiteKey()
        if (!isApiConfigured || !siteKey) { showToast(t('form.captchaNoKey')); return }
        setCaptchaSiteKey(siteKey)
        const next: PickerState = { lngLat: anchor, segment: geometry, segmentKey: key, myEmoji: mine, pendingEmoji: emoji, captcha: true, token: '', busy: false }
        pickerRef.current = next
        setPicker(next)
        return
      }
      showToast((error as Error)?.message || t('reaction.toast.error'))
      setPicker((current) => (current && current.segmentKey === key ? { ...current, busy: false } : current))
    }
  }, [captchaSiteKey, onDeleteReaction, onPostReaction, refreshReactions, showToast, t])

  // Create the map once. The style URL is remote configuration: /api/health
  // first, the built-in OpenFreeMap style when that fails or the app runs in
  // demo mode. Nothing else is prefetched — sources cover the visible map only.
  useEffect(() => {
    if (!webglSupported()) return undefined
    // A hot reload can replace this component while its old map is gone; the
    // status must fall back to loading before the new instance exists, or the
    // data effects would install sources on a style that is still fetching.
    setStatus('loading')
    let cancelled = false
    let instance: MapLibreMap
    let failTimer: ReturnType<typeof setTimeout> | undefined
    ;(async () => {
      const style = (await getMapStyleUrl()) || DEFAULT_MAP_STYLE_URL
      if (cancelled) return
      try {
        instance = new LibreMap({
          container: containerRef.current as HTMLElement,
          style,
          center: initialView.center,
          zoom: initialView.zoom,
          maxPitch: 0,
          dragRotate: false,
          pitchWithRotate: false,
          attributionControl: { compact: true },
        })
      } catch {
        setStatus('failed')
        return
      }
      instance.touchZoomRotate.disableRotation()
      // The compact attribution auto-expands the moment its text arrives:
      // MapLibre adds `open` + `maplibregl-compact-show` when the control
      // leaves its attrib-empty state, which happens on the TileJSON metadata
      // (sourcedata), not at construction — so a one-shot collapse after
      // `new Map()` is a no-op and the expanded panel used to sit over the
      // streets for the whole first tile load, its text running under the i
      // button (#56). Collapse on every event that can fill it, until the
      // rider touches the control — after that the disclosure is theirs.
      const collapseAttribution = () => {
        if (cancelled || attributionTouchedRef.current) return
        const el = instance.getContainer().querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show, .maplibregl-ctrl-attrib.maplibregl-compact[open]')
        el?.removeAttribute('open')
        el?.classList.remove('maplibregl-compact-show')
      }
      instance.on('styledata', collapseAttribution)
      instance.on('sourcedata', collapseAttribution)
      const markAttributionTouched = (event: MouseEvent) => {
        if ((event.target as Element | null)?.closest?.('.maplibregl-ctrl-attrib-button')) attributionTouchedRef.current = true
      }
      instance.getContainer().addEventListener('click', markAttributionTouched, true)
      instance.addControl(new NavigationControl({ showCompass: false }), 'top-left')
      // The 1km spacing rule, the 10km report limit and the route planner are all
      // stated in kilometres, so the map has to show a scale.
      instance.addControl(new ScaleControl({ unit: 'metric', maxWidth: 88 }), 'bottom-right')
      setMap(instance)
      liveMapRef.current = instance
      // Dark is a paint transform, so it can only run once the style exists.
      // Doing it at `style.load` instead of after `load` is what stops a dark
      // device from painting the style's pale ground for a frame.
      instance.once('style.load', () => {
        if (cancelled) return
        if (document.documentElement.classList.contains('dark') && !darkPaintRef.current) {
          // mapStyle.ts speaks the minimal MapStyleLike surface; a full Map satisfies it (cast only).
          darkPaintRef.current = applyDarkMapPaint(instance as unknown as MapStyleLike, APP_LAYER_IDS)
        }
      })
      failTimer = setTimeout(() => { if (!cancelled && !instance.isStyleLoaded()) setStatus('failed') }, 15000)
      instance.on('load', () => {
        if (cancelled) return
        clearTimeout(failTimer)
        setStatus('ready')
        collapseAttribution()
      })
      // Bounds are read before the style resolves, so the first report fetch
      // starts with the map instead of waiting on tiles.
      const emitBounds = () => {
        const center = instance.getCenter()
        const raw = instance.getBounds()
        const bounds = padBounds({ south: raw.getSouth(), west: raw.getWest(), north: raw.getNorth(), east: raw.getEast() }, 0.1)
        try {
          localStorage.setItem('cycload_map_view', JSON.stringify({ lat: center.lat, lng: center.lng, zoom: instance.getZoom() }))
        } catch { /* Storage may be unavailable in private browsing. */ }
        callbacks.current.onBoundsChange?.({ ...bounds, zoom: instance.getZoom(), center: { lat: center.lat, lng: center.lng } })
      }
      instance.on('moveend', emitBounds)
      emitBounds()
    })()
    return () => {
      cancelled = true
      clearTimeout(failTimer)
      if (liveMapRef.current === instance) liveMapRef.current = null
      instance?.remove()
      setMap(null)
    }
  }, [initialView])

  // MapLibre labels its controls in English; the app's own language applies.
  // A separate effect (not the creation one) so switching language relabels
  // them without tearing the map down.
  useEffect(() => {
    if (!map) return
    const attributionButton = map.getContainer().querySelector('.maplibregl-ctrl-attrib-button')
    attributionButton?.setAttribute('aria-label', t('map.attribution'))
    attributionButton?.setAttribute('title', t('map.attribution'))
    map.getCanvas().setAttribute('aria-label', t('map.label'))
    for (const [selector, label] of [['.maplibregl-ctrl-zoom-in', t('map.zoomIn')], ['.maplibregl-ctrl-zoom-out', t('map.zoomOut')]]) {
      const button = map.getContainer().querySelector(selector)
      button?.setAttribute('aria-label', label)
      button?.setAttribute('title', label)
    }
  }, [map, t])

  // The App still speaks the three map operations it used with Leaflet
  // (fitBounds, flyTo, getZoom); this facade keeps them working without
  // leaking MapLibre outside MapView. Motion is skipped when the OS asks for
  // reduced motion.
  useEffect(() => {
    if (!map || liveMapRef.current !== map) return undefined
    const facade: MapFacade = {
      fitBounds(points, { maxZoom = 15, padding = null } = {}) {
        if (!Array.isArray(points) || points.length === 0) return
        let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity
        for (const point of points) {
          const lng = Number(Array.isArray(point) ? point[1] : point?.lng)
          const lat = Number(Array.isArray(point) ? point[0] : point?.lat)
          if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
          west = Math.min(west, lng); east = Math.max(east, lng)
          south = Math.min(south, lat); north = Math.max(north, lat)
        }
        if (![west, south, east, north].every(Number.isFinite)) return
        // A finished route is fitted into the part of the map its sheet leaves
        // visible, so the padding travels with the call.
        map.fitBounds([[west, south], [east, north]] as [[number, number], [number, number]], padding ? { maxZoom, duration: 0, padding } : { maxZoom, duration: 0 })
      },
      flyTo([lat, lng], zoom) {
        // #74: every facade flyTo shows the chip; a new flyTo first tears down
        // the previous timer and idle listener so neither leaks. Manual pans
        // never come through here, so they stay chip-free.
        if (flyChipTimerRef.current) clearTimeout(flyChipTimerRef.current)
        if (flyChipIdleRef.current) map.off('idle', flyChipIdleRef.current)
        const hideFlyChip = () => {
          if (flyChipTimerRef.current) { clearTimeout(flyChipTimerRef.current); flyChipTimerRef.current = undefined }
          if (flyChipIdleRef.current) { map.off('idle', flyChipIdleRef.current); flyChipIdleRef.current = null }
          setFlying(false)
        }
        flyChipIdleRef.current = hideFlyChip
        map.on('idle', hideFlyChip)
        // Tiles that never finish (offline, style hiccup) must not leave the
        // chip up forever: 8s is always enough to say "done waiting".
        flyChipTimerRef.current = setTimeout(hideFlyChip, 8000)
        setFlying(true)
        map.flyTo({ center: [lng, lat], zoom, duration: prefersReducedMotion() ? 0 : 800 })
      },
      getZoom() { return map.getZoom() },
    }
    mapRef.current = facade
    return () => {
      if (mapRef.current === facade) mapRef.current = null
      if (flyChipTimerRef.current) clearTimeout(flyChipTimerRef.current)
      if (flyChipIdleRef.current) map.off('idle', flyChipIdleRef.current)
      flyChipTimerRef.current = undefined
      flyChipIdleRef.current = null
      setFlying(false)
    }
  }, [map, mapRef])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return undefined
    installLayers(map)
    return undefined
  }, [map, status])

  // Dark is a style-paint transform, not a filter over the tile pane. The
  // observer follows the class App mirrors onto <html>, so the basemap changes
  // with the rest of the UI; the light theme restores the stored originals.
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return undefined
    const apply = () => {
      const dark = document.documentElement.classList.contains('dark')
      // mapStyle.ts speaks the minimal MapStyleLike surface; a full Map satisfies it (cast only).
      if (dark && !darkPaintRef.current) darkPaintRef.current = applyDarkMapPaint(map as unknown as MapStyleLike, APP_LAYER_IDS)
      else if (!dark && darkPaintRef.current) {
        restoreMapPaint(map as unknown as MapStyleLike, darkPaintRef.current)
        darkPaintRef.current = null
      }
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => {
      observer.disconnect()
      if (darkPaintRef.current) restoreMapPaint(map as unknown as MapStyleLike, darkPaintRef.current)
      darkPaintRef.current = null
    }
  }, [map, status])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return
    ;(map.getSource('report-clusters') as GeoJSONSource | undefined)?.setData(clusterData)
    ;(map.getSource('report-lines') as GeoJSONSource | undefined)?.setData(reportData.lines)
    ;(map.getSource('report-points') as GeoJSONSource | undefined)?.setData(reportData.points)
    ;(map.getSource('report-info') as GeoJSONSource | undefined)?.setData(reportData.information)
  }, [map, status, reportData, clusterData])

  // Hiding a level is a paint-level filter, so the data it hides is still
  // loaded: turning a level back on costs no request, and the coverage grid and
  // the legend keep describing every loaded report.
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return
    const hidden: FilterSpecification | null = hiddenLevels.length ? ['literal', hiddenLevels] : null
    const withLevels = (base: FilterSpecification | null): FilterSpecification | null => {
      if (!hidden) return base
      const hideOne = ['!', ['in', ['get', 'level'], hidden]] as FilterSpecification
      return base ? ['all', base, hideOne] as FilterSpecification : hideOne
    }
    const layers: Record<string, FilterSpecification | null> = {
      'report-line-solid': ['==', ['get', 'confirmed'], true],
      'report-line-dash': ['!=', ['get', 'confirmed'], true],
      'report-point-halo': null,
      'report-point': null,
      'report-cluster': null,
    }
    for (const [id, base] of Object.entries(layers)) {
      if (map.getLayer(id)) map.setFilter(id, withLevels(base))
    }
  }, [map, status, hiddenLevels])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return
    ;(map.getSource('reference') as GeoJSONSource | undefined)?.setData(referenceData)
    const visibility = showReference ? 'visible' : 'none'
    for (const id of ['reference-casing', 'reference-solid', 'reference-dashed']) map.setLayoutProperty(id, 'visibility', visibility)
  }, [map, status, referenceData, showReference])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return
    ;(map.getSource('coverage') as GeoJSONSource | undefined)?.setData(coverageData)
    map.setLayoutProperty('coverage-fill', 'visibility', showCoverage ? 'visible' : 'none')
  }, [map, status, coverageData, showCoverage])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return
    ;(map.getSource('route') as GeoJSONSource | undefined)?.setData(routeData)
    // maplibre's paint value type does not admit null, though clearing a paint property with null is the documented reset (cast only).
    map.setPaintProperty('route-line', 'line-dasharray', (routeComplete ? null : [1.4, 1]) as unknown as DataDrivenPropertyValueSpecification<number[]>)
  }, [map, status, routeData, routeComplete])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return
    ;(map.getSource('selected-road') as GeoJSONSource | undefined)?.setData(roadData)
  }, [map, status, roadData])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return
    ;(map.getSource('route-endpoints') as GeoJSONSource | undefined)?.setData(endpointData)
  }, [map, status, endpointData])

  // リアクションの取得は App が reactionGroups を渡さない場合の内部経路。パンのたびに
  // 同じパディング済み bounds で取り、報告取得と同じ 250ms デバウンスに乗せる。
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map || !reactionsEnabled || groupsProvided) return undefined
    const debouncer = createDebouncer(250)
    const load = () => {
      const raw = map.getBounds()
      const bounds = padBounds({ south: raw.getSouth(), west: raw.getWest(), north: raw.getNorth(), east: raw.getEast() }, 0.1)
      boundsRef.current = bounds
      fetchReactions(bounds)
        .then((page) => { setInternalGroups(page.reactions); callbacks.current.onReactionsChange?.(page.reactions) })
        .catch(() => { /* 失敗時は次のパンで再試行 */ })
    }
    const onMoveEnd = () => debouncer.schedule(load)
    map.on('moveend', onMoveEnd)
    load()
    return () => { debouncer.cancel(); map.off('moveend', onMoveEnd) }
  }, [map, status, reactionsEnabled, groupsProvided])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return
    ;(map.getSource('reaction-clusters') as GeoJSONSource | undefined)?.setData(reactionClusterData)
    ;(map.getSource('reaction-good') as GeoJSONSource | undefined)?.setData(goodData)
    ;(map.getSource('reaction-blocked') as GeoJSONSource | undefined)?.setData(blockedData)
    ;(map.getSource('reaction-draft') as GeoJSONSource | undefined)?.setData(draftData)
  }, [map, status, reactionClusterData, goodData, blockedData, draftData])

  // 長押し（press.ts の 500ms/12px slop と同じ定数）→始点固定→ドラッグで同じ道路に沿って
  // 範囲ハイライト（パン停止＋現在長表示）→離してピッカー。ドラッグが短い・無い場合は
  // 押した点中心の約200mが既定範囲。タスク中（isAddingMode）は従来どおり点配置で、
  // こちらのピッカーは出さない。右クリックは長押し成立と同等（contextmenu で即arm）。
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map || !reactionsEnabled) return undefined
    const element = map.getContainer()
    interface Press {
      pointerId: number
      button: number
      startXY: [number, number]
      armTimer: ReturnType<typeof setTimeout> | null
      armed: boolean
      road: RoadCandidate
      startProj: Projection
      moved: boolean
    }
    let press: Press | null = null
    let frame = 0
    let lastXY: [number, number] | null = null

    const updateDraft = () => {
      frame = 0
      if (!press || !press.armed || !lastXY || !snapRoadAtPoint) return
      const rect = element.getBoundingClientRect()
      const lngLat = map.unproject([lastXY[0] - rect.left, lastXY[1] - rect.top] as [number, number])
      const endProj = projectOnPolyline([lngLat.lat, lngLat.lng], press.road.geometry)
      if (!endProj) return
      const segment = segmentFromDrag(press.road.geometry, press.startProj, endProj)
      const screen = map.project([lngLat.lng, lngLat.lat])
      setDraft({ segment, screen: [screen.x, screen.y], moved: press.moved })
    }

    const arm = (clientX: number, clientY: number): boolean => {
      if (!press) return false
      const result = snapRoadAtPoint?.(clientX, clientY)
      if (!result?.snap) {
        // 道路から50m以上離れた長押しは区間を作らずヒントだけ出す。
        showToast(t('reaction.toast.needRoad'))
        return false
      }
      press.armed = true
      press.road = result.snap.candidate
      press.startProj = result.snap.projection
      map.dragPan.disable()
      try { navigator.vibrate?.(10) } catch { /* Haptics are best-effort. */ }
      const screen = map.project([result.lngLat.lng, result.lngLat.lat])
      setDraft({ segment: defaultSegment(result.snap.candidate.geometry, result.snap.projection), screen: [screen.x, screen.y], moved: false })
      return true
    }

    const finish = (clientX: number, clientY: number) => {
      if (!press || !press.armed) return
      const rect = element.getBoundingClientRect()
      const lngLat = map.unproject([clientX - rect.left, clientY - rect.top] as [number, number])
      // ドラッグ先が別道路でも押した道路のまま延ばす（roadSegment.ts の方針）。
      const endProj = projectOnPolyline([lngLat.lat, lngLat.lng], press.road.geometry)
      const segment = endProj
        ? segmentFromDrag(press.road.geometry, press.startProj, endProj)
        : defaultSegment(press.road.geometry, press.startProj)
      map.dragPan.enable()
      setDraft(null)
      // 解放後に続く click がポップアップ等を開かないよう、配置と同じ抑制を使う。
      placedAt.current = Date.now()
      openPickerForSegment(segment, [lngLat.lng, lngLat.lat])
    }

    const cleanup = () => {
      if (press?.armTimer) clearTimeout(press.armTimer)
      if (press?.armed) map.dragPan.enable()
      press = null
      lastXY = null
      if (frame) { cancelAnimationFrame(frame); frame = 0 }
      setDraft(null)
    }

    function onPointerDown(event: PointerEvent) {
      if (event.button === 2) return // 右ボタンは contextmenu 側で拾う
      if (isAddingRef.current || !mapClicksRef.current) return
      if ((event.target as Element | null)?.closest?.('.maplibregl-ctrl, .maplibregl-popup, .maplibregl-marker, .map-reaction-picker')) return
      if (press) return
      press = { pointerId: event.pointerId, button: event.button, startXY: [event.clientX, event.clientY], armTimer: null, armed: false, road: { geometry: [] }, startProj: { point: [0, 0], distanceMeters: 0, alongMeters: 0 }, moved: false }
      press.armTimer = setTimeout(() => { if (press && !press.moved) arm(event.clientX, event.clientY) }, LONG_PRESS_MS)
    }
    function onPointerMove(event: PointerEvent) {
      if (!press || (press.button !== 2 && event.pointerId !== press.pointerId)) return
      const movedPx = Math.hypot(event.clientX - press.startXY[0], event.clientY - press.startXY[1])
      if (!press.armed && movedPx > PRESS_SLOP_PX) {
        // 500ms前に slop 以上動いたらそれはパン。press.ts と同じ判定でタイマーを落とす。
        press.moved = true
        if (press.armTimer) { clearTimeout(press.armTimer); press.armTimer = null }
        return
      }
      if (!press.armed) return
      press.moved = true
      lastXY = [event.clientX, event.clientY]
      if (!frame) frame = requestAnimationFrame(updateDraft)
    }
    function onPointerUp(event: PointerEvent) {
      if (!press || (press.button !== 2 && event.pointerId !== press.pointerId)) return
      const wasArmed = press.armed
      if (press.armTimer) { clearTimeout(press.armTimer); press.armTimer = null }
      if (wasArmed) finish(event.clientX, event.clientY)
      press = null
      lastXY = null
      if (frame) { cancelAnimationFrame(frame); frame = 0 }
    }
    function onPointerCancel(event: PointerEvent) {
      if (!press || (press.button !== 2 && event.pointerId !== press.pointerId)) return
      cleanup()
    }
    function onContextMenu(event: MouseEvent) {
      if (isAddingRef.current || !mapClicksRef.current) return
      if ((event.target as Element | null)?.closest?.('.maplibregl-ctrl, .maplibregl-popup, .maplibregl-marker, .map-reaction-picker')) return
      event.preventDefault()
      if (press) return
      press = { pointerId: -1, button: 2, startXY: [event.clientX, event.clientY], armTimer: null, armed: false, road: { geometry: [] }, startProj: { point: [0, 0], distanceMeters: 0, alongMeters: 0 }, moved: false }
      arm(event.clientX, event.clientY)
    }
    element.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('pointercancel', onPointerCancel)
    element.addEventListener('contextmenu', onContextMenu)
    return () => {
      cleanup()
      element.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointercancel', onPointerCancel)
      element.removeEventListener('contextmenu', onContextMenu)
    }
  }, [map, status, reactionsEnabled, snapRoadAtPoint, openPickerForSegment, showToast, t])

  // ピッカーの閉じる導線: Esc / 外側タップ / パン。
  useEffect(() => {
    if (!picker) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      pickerRef.current = null
      setPicker(null)
    }
    const onDown = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.('.map-reaction-picker')) return
      pickerRef.current = null
      setPicker(null)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [picker])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map || !picker) return undefined
    const onMoveStart = () => { pickerRef.current = null; setPicker(null) }
    map.on('movestart', onMoveStart)
    return () => { map.off('movestart', onMoveStart) }
  }, [map, status, picker])

  // ピッカーの表示位置（指の近く）。横幅が細い画面では中央に寄せて画面からはみ出さないようにする。
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map || !picker) { setPickerPos(null); return undefined }
    const update = () => {
      const point = map.project(picker.lngLat)
      const width = map.getContainer().clientWidth
      const x = width >= 280 ? Math.max(140, Math.min(width - 140, point.x)) : width / 2
      setPickerPos({ x, y: Math.max(64, point.y) })
    }
    update()
    map.on('resize', update)
    return () => { map.off('resize', update) }
  }, [map, status, picker])

  // 自分がリアクションを付けた区間のバッジ（myReactions.ts の localStorage 由来）。
  // 表示専用の印で、サーバーの 1人1区間1票 判定とは独立。
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map || !reactionsEnabled) return undefined
    const elements = badgeElements.current
    let frame = 0
    const update = () => {
      frame = 0
      for (const [key, element] of elements) {
        const group = groups.find((entry) => entry.segment_key === key)
        if (!group) { element.style.display = 'none'; continue }
        const point = map.project([group.center_lng, group.center_lat])
        element.style.display = ''
        element.style.transform = `translate3d(${Math.round(point.x) - 11}px, ${Math.round(point.y) - 24}px, 0)`
      }
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }
    schedule()
    map.on('move', schedule)
    map.on('resize', schedule)
    return () => {
      map.off('move', schedule)
      map.off('resize', schedule)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [map, status, reactionsEnabled, groups, myReactions])

  // MapLibre pans and rotates on its own key handler, which would run alongside
  // this one and double every arrow press. Placement owns the keys while the
  // crosshair is up, so its handler stands down for exactly that window.
  useEffect(() => {
    if (!map) return undefined
    if (crosshair) map.keyboard.disable()
    else map.keyboard.enable()
    return () => { map.keyboard.enable() }
  }, [map, crosshair])

  const handleCrosshairKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!crosshair || !map) return
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const step = event.shiftKey ? 160 : 48
    // panBy's axes are the content's, not the camera's: a negative y offset
    // moves the view north and a positive x offset moves it east (measured).
    // Arrow keys name the direction the rider wants to look, so they invert it.
    const panByKey: Record<string, [number, number]> = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] }
    const pan = panByKey[event.key]
    if (pan) {
      event.preventDefault()
      event.stopPropagation()
      // Instant, like MapLibre's own arrow handling: a key press is a discrete
      // step a rider presses repeatedly, and an eased pan queues behind itself.
      map.panBy(pan, { duration: 0 })
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      const centre = map.getCenter()
      if (isAddingRef.current) {
        callbacks.current.onMapClick?.({ lat: centre.lat, lng: centre.lng })
        return
      }
      // タスク外ではクロスヘア中央の道路に既定範囲（約200m）でピッカーを開く代替導線。
      if (!reactionsEnabledRef.current || !mapClicksRef.current) return
      const rect = map.getContainer().getBoundingClientRect()
      const result = snapRoadAtPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      if (!result) return
      if (!result.snap) { showToast(t('reaction.toast.needRoad')); return }
      openPickerForSegment(defaultSegment(result.snap.candidate.geometry, result.snap.projection), [result.lngLat.lng, result.lngLat.lat])
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setCrosshair(false)
      crosshairButtonRef.current?.focus()
    }
  }, [crosshair, map, snapRoadAtPoint, openPickerForSegment, showToast, t])

  const toggleCrosshair = () => {
    const next = !crosshair
    setCrosshair(next)
    // Focus is what makes the arrow keys land on the map, and it goes back to
    // the control on exit so the next Tab does not restart at the skip link.
    if (next) containerRef.current?.focus()
    else crosshairButtonRef.current?.focus()
  }

  const focusReportButton = useCallback((reportId: string | number) => {
    reportButtons.current.get(String(reportId))?.focus()
  }, [])

  // Popups are React content portalled into MapLibre's popup element, so the
  // confirm/helpful/flag controls keep their state and live regions while the
  // map moves under them.
  const closePopup = useCallback((restoreFocus = false) => {
    const current = popupRef.current
    if (!current) return
    popupRef.current = null
    current.popup.remove()
    setPopup(null)
    if (restoreFocus && current.fromKeyboard) {
      const active = document.activeElement
      if (!active || active === document.body || current.host.contains(active)) focusReportButton(current.id)
    }
  }, [focusReportButton])
  closePopupRef.current = closePopup

  const openPopup = useCallback(({ type, id, lngLat, fromKeyboard = false, focus = fromKeyboard }: {
    type: 'report' | 'reference' | 'reaction'
    id: string | number
    lngLat: LngLatLike
    fromKeyboard?: boolean
    focus?: boolean
  }) => {
    if (!map || liveMapRef.current !== map) return false
    closePopup()
    const host = document.createElement('div')
    host.className = 'report-popup'
    const instance = new Popup({ closeButton: true, closeOnClick: false, focusAfterOpen: false, maxWidth: '300px', className: 'map-popup' })
      .setLngLat(lngLat)
      .setDOMContent(host)
      .addTo(map)
    const entry: PopupEntry = { popup: instance, host, type, id: String(id), fromKeyboard, focus }
    popupRef.current = entry
    instance.on('close', () => {
      if (popupRef.current !== entry) return
      popupRef.current = null
      setPopup(null)
      if (entry.fromKeyboard) {
        const active = document.activeElement
        if (!active || active === document.body || host.contains(active)) focusReportButton(entry.id)
      }
    })
    setPopup({ type, id: String(id), host, fromKeyboard, focus })
    return true
  }, [map, closePopup, focusReportButton])

  openReportRef.current = (report: Report, lngLat: LngLatLike, options?: { fromKeyboard?: boolean; focus?: boolean }) => openPopup({ type: 'report', id: report.id, lngLat, ...options })

  useEffect(() => {
    if (!popup?.focus) return undefined
    let cancelled = false, attempts = 12
    const tryFocus = () => {
      if (cancelled) return
      if (focusFirstPopupControl(popup.host)) return
      if (--attempts > 0) setTimeout(tryFocus, 20)
    }
    tryFocus()
    return () => { cancelled = true }
  }, [popup])

  // A keyboard-opened popup is dismissed with Escape (MapLibre does not do this
  // for us), and its close returns focus to the report's overlay button.
  useEffect(() => {
    if (!popup) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      closePopup(true)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [popup, closePopup])

  // Pointer handling: fine pointers place with a click, coarse pointers place
  // with a tap exactly as they did before the engine migration (#15). A second finger cancels
  // placement so a pinch never drops a point, and gestures starting on a
  // MapLibre control or an open popup belong to that control.
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return undefined
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
    const clickOnMap = (event: MapMouseEvent) => {
      // A marker (a route handle) is a control, not a map tap: pressing it
      // starts a drag, and the click that follows must not add a waypoint
      // underneath it or open a report behind it.
      if ((event.originalEvent?.target as Element | null)?.closest?.('.maplibregl-marker, .maplibregl-ctrl, .maplibregl-popup, .map-reaction-picker')) return
      if (clickSuppressed({ placedAt: placedAt.current, now: Date.now() })) return
      if (!mapClicksRef.current) return
      if (isAddingRef.current) {
        if (coarse) return
        callbacks.current.onMapClick?.({ lat: event.lngLat.lat, lng: event.lngLat.lng })
        return
      }
      closePopupRef.current?.(false)
      const hits = map.queryRenderedFeatures(event.point, { layers: REPORT_HIT_LAYERS })
      if (hits.length === 0) {
        // 報告ヒット優先: 報告・情報・参照に重ならないリアクション線だけがここで開く。
        if (reactionsEnabledRef.current) {
          const reactionHits = map.queryRenderedFeatures(event.point, { layers: REACTION_HIT_LAYERS })
          const segmentKey = String(reactionHits[0]?.properties?.segment_key ?? '')
          if (segmentKey) openPopup({ type: 'reaction', id: segmentKey, lngLat: [event.lngLat.lng, event.lngLat.lat] })
        }
        return
      }
      const hit = hits[0]
      const hitId = String(hit.properties?.id ?? '')
      if (hit.layer.id.startsWith('reference-')) {
        const route = referenceRef.current.find((entry) => String(entry.id) === hitId)
        if (route) openPopup({ type: 'reference', id: hitId, lngLat: [event.lngLat.lng, event.lngLat.lat] })
        return
      }
      const report = reportsRef.current.find((entry) => String(entry.id) === hitId)
      if (report) openReportRef.current?.(report, [event.lngLat.lng, event.lngLat.lat], { fromKeyboard: false })
    }
    map.on('click', clickOnMap)
    if (!coarse) {
      map.on('mousemove', (event: MapMouseEvent) => {
        if (isAddingRef.current) { map.getCanvas().style.cursor = 'crosshair'; return }
        const layers = reactionsEnabledRef.current ? [...REPORT_HIT_LAYERS, ...REACTION_HIT_LAYERS] : REPORT_HIT_LAYERS
        const hits = map.queryRenderedFeatures(event.point, { layers })
        map.getCanvas().style.cursor = hits.length > 0 ? 'pointer' : 'grab'
      })
    }
    return () => {
      map.off('click', clickOnMap)
    }
  }, [map, status, openPopup])

  const pointers = useRef(new Set<number>())
  const down = useRef<{ id: number; x: number; y: number; at: number } | null>(null)
  const placedAt = useRef(NaN)
  useEffect(() => {
    if (!map || status !== 'ready' || !isAddingMode) return undefined
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
    if (!coarse) return undefined
    const element = map.getContainer()
    function onDown(event: PointerEvent) {
      if ((event.target as Element | null)?.closest?.('.maplibregl-ctrl, .maplibregl-popup, .maplibregl-marker')) return
      pointers.current.add(event.pointerId)
      down.current = pointers.current.size === 1
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, at: Date.now() }
        : null
    }
    // The same touch's following click lands on whatever the placement just
    // rendered under the finger. Swallow it when it carries the placement's
    // coordinates, so one gesture cannot both place a point and press a control.
    function suppressReleaseClick(x: number, y: number) {
      function remove() {
        document.removeEventListener('click', onReleaseClick, true)
        clearTimeout(timer)
      }
      function onReleaseClick(event: MouseEvent) {
        if (!clickSuppressed({ placedAt: placedAt.current, now: Date.now() })) return remove()
        if (Math.hypot(event.clientX - x, event.clientY - y) > 2) return
        event.stopPropagation()
        event.preventDefault()
        remove()
      }
      const timer = setTimeout(remove, SUPPRESS_CLICK_MS)
      document.addEventListener('click', onReleaseClick, true)
    }
    function onUp(event: PointerEvent) {
      pointers.current.delete(event.pointerId)
      const start = down.current
      down.current = null
      if (!start || start.id !== event.pointerId) return
      const movedPx = Math.hypot(event.clientX - start.x, event.clientY - start.y)
      if (classifyPress({ coarse: true, downAt: start.at, upAt: Date.now(), movedPx, tapPlaces: true }) !== 'place') return
      placedAt.current = Date.now()
      suppressReleaseClick(event.clientX, event.clientY)
      try { navigator.vibrate?.(10) } catch { /* Haptics are best-effort. */ }
      const rect = element.getBoundingClientRect()
      // onUp is a hoisted function declaration, so the effect's null guard does not narrow `map` here; it is non-null whenever a pointer is down (non-null assertion only).
      const lngLat = map!.unproject([event.clientX - rect.left, event.clientY - rect.top] as [number, number])
      callbacks.current.onMapClick?.({ lat: lngLat.lat, lng: lngLat.lng })
    }
    function onCancel(event: PointerEvent) {
      pointers.current.delete(event.pointerId)
      down.current = null
    }
    element.addEventListener('pointerdown', onDown)
    document.addEventListener('pointerup', onUp)
    document.addEventListener('pointercancel', onCancel)
    return () => {
      pointers.current.clear()
      down.current = null
      element.removeEventListener('pointerdown', onDown)
      document.removeEventListener('pointerup', onUp)
      document.removeEventListener('pointercancel', onCancel)
    }
  }, [map, status, isAddingMode])

  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return undefined
    map.getCanvas().style.cursor = isAddingMode ? 'crosshair' : 'grab'
    return undefined
  }, [map, status, isAddingMode])

  // Keyboard overlay: MapLibre features are canvas pixels, not DOM, so each
  // report gets a real 44px button positioned over it. The buttons ignore
  // pointer input (the canvas keeps every tap and drag) and are focused by Tab,
  // which is what gives the report popups a keyboard path at all.
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return undefined
    const elements = reportButtons.current
    let frame = 0
    const update = () => {
      frame = 0
      for (const [id, element] of elements) {
        const anchor = anchors.get(id)
        if (!anchor) { element.style.display = 'none'; continue }
        const point = map.project(anchor)
        element.style.display = ''
        element.style.transform = `translate3d(${Math.round(point.x) - 22}px, ${Math.round(point.y) - 22}px, 0)`
      }
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }
    schedule()
    map.on('move', schedule)
    map.on('resize', schedule)
    return () => {
      map.off('move', schedule)
      map.off('resize', schedule)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [map, status, anchors, reports])

  // Route handles are MapLibre DOM markers so dragging, numbering and the 44px
  // touch target behave as they did before the engine migration. A rejected drag is rolled back
  // by App through the returned marker facade.
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return undefined
    const markers: MapLibreMarker[] = []
    let chosen = 0
    routePoints.forEach((point, index) => {
      const isAuto = Boolean(point.auto)
      if (!isAuto) chosen += 1
      const element = document.createElement('div')
      element.className = `route-point-marker${isAuto ? ' auto' : ''}${routeComplete ? '' : ' draggable'}${index === 0 ? ' start' : index === routePoints.length - 1 ? ' end' : ''}`
      element.title = t('map.point', { number: index + 1 })
      element.innerHTML = isAuto ? '<span aria-hidden="true"></span>' : `<span>${chosen}</span>`
      const marker = new Marker({ element, draggable: !routeComplete, anchor: 'center' })
        .setLngLat([Number(point.lng), Number(point.lat)] as [number, number])
        .addTo(map)
      marker.on('dragend', () => {
        const lngLat = marker.getLngLat()
        callbacks.current.onMoveRoutePoint?.(index, { lat: lngLat.lat, lng: lngLat.lng }, {
          setLatLng: ({ lat, lng }) => marker.setLngLat([Number(lng), Number(lat)] as [number, number]),
        })
      })
      markers.push(marker)
    })
    return () => { for (const marker of markers) marker.remove() }
  }, [map, status, routePoints, routeComplete, t])

  // Line handles: the rider grabs the line between two waypoints and pulls it
  // onto another street instead of hunting for the nearest pin. They are
  // MapLibre DOM markers like the waypoints, so the 44px target is the same
  // thing here. `routeHandles` is fine-pointer only (App decides it): on a
  // phone a fat invisible grab zone along the line would swallow the panning
  // drag the map lives on. A drop lands through the same insertion a tap uses,
  // narrowed to the stretch the handle was grabbed on, so a long pull means
  // "bend this stretch" and never "append after the goal".
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map || !routeHandles) return undefined
    const markers = (routeHandlePositions(routeLine as AnyPoint[]) as RouteMark[]).map((position) => {
      const element = document.createElement('div')
      element.className = 'route-line-handle'
      element.title = t('route.handle')
      element.innerHTML = '<span aria-hidden="true"></span>'
      const marker = new Marker({ element, draggable: true, anchor: 'center' })
        .setLngLat([Number(position.lng), Number(position.lat)] as [number, number])
        .addTo(map)
      marker.on('dragend', () => {
        const lngLat = marker.getLngLat()
        // The handle is a reshaping affordance, not a waypoint: it is removed
        // rather than left where it was dropped, and the next render places
        // the set back on the line the drop produced.
        marker.remove()
        callbacks.current.onRouteHandleDrop?.({ lat: lngLat.lat, lng: lngLat.lng }, { lat: position.lat, lng: position.lng })
      })
      return marker
    })
    return () => { for (const marker of markers) marker.remove() }
  }, [map, status, routeLine, routeHandles, t])

  // Direction chevrons: annotation, never a control.
  useEffect(() => {
    if (!map || status !== 'ready' || liveMapRef.current !== map) return undefined
    const markers = (routeDirectionMarks(routeLine as AnyPoint[]) as RouteMark[]).map((mark) => {
      const element = document.createElement('div')
      element.className = 'route-arrow'
      element.setAttribute('aria-hidden', 'true')
      element.innerHTML = `<span style="transform:rotate(${mark.bearing}deg)"></span>`
      return new Marker({ element, anchor: 'center' }).setLngLat([mark.lng, mark.lat] as [number, number]).addTo(map)
    })
    return () => { for (const marker of markers) marker.remove() }
  }, [map, status, routeLine])

  // The nearby list's jump: fly to the report, open its popup and land focus on
  // its first action. That is the #25 contract, unchanged by the map engine.
  useEffect(() => {
    if (!mapApiRef || !map || liveMapRef.current !== map) return undefined
    mapApiRef.current = {
      closePopup() { closePopupRef.current?.(false) },
      focusReport(id: string | number) {
        const report = reportsRef.current.find((entry) => String(entry.id) === String(id))
        if (!report) return false
        const anchor = reportAnchor(report)
        if (!anchor) return false
        map.flyTo({ center: anchor, zoom: Math.max(map.getZoom(), 16), duration: prefersReducedMotion() ? 0 : 900 })
        openReportRef.current?.(report, anchor, { fromKeyboard: true, focus: true })
        return true
      },
    }
    return () => { mapApiRef.current = null }
  }, [map, mapApiRef])

  const popupReport = popup?.type === 'report'
    ? reports.find((report) => String(report.id) === popup.id) || null
    : null
  const popupReference = popup?.type === 'reference'
    ? referenceRoutes.find((route) => String(route.id) === popup.id) || null
    : null
  const popupReaction = useMemo(() => popup?.type === 'reaction'
    ? groups.find((group) => String(group.segment_key) === popup.id) || null
    : null, [popup, groups])
  // タップした区間に重なる 👍/✗ 両方のグループを件数表示に使う。
  const popupReactionRelated = useMemo(() => {
    if (!popupReaction) return { good: null as ReactionGroup | null, blocked: null as ReactionGroup | null, mine: null as ReactionEmoji | null, myKey: '' }
    const related = groups.filter((group) => group === popupReaction || reactionSegmentsOverlap(group.geometry, popupReaction.geometry))
    const good = related.find((group) => group.emoji === 'good') || null
    const blocked = related.find((group) => group.emoji === 'blocked') || null
    const myKey = [popupReaction, good, blocked].map((group) => group?.segment_key ?? '').find((key) => Boolean(key && myReactions[key])) ?? ''
    return { good, blocked, mine: (myKey && myReactions[myKey]) || null, myKey }
  }, [popupReaction, groups, myReactions])

  const popupReact = useCallback((emoji: ReactionEmoji) => {
    if (!popupReaction) return
    setReactionBusy(true)
    submitReaction(emoji, popupReaction.geometry, [popupReaction.center_lng, popupReaction.center_lat])
      .finally(() => setReactionBusy(false))
  }, [popupReaction, submitReaction])
  const popupCancel = useCallback(() => {
    if (!popupReaction || !popupReactionRelated.mine || !popupReactionRelated.myKey) return
    setReactionBusy(true)
    // 同じ絵文字の再送 = 取り消しなので、みこと同じ絵文字を流す。
    submitReaction(popupReactionRelated.mine, popupReaction.geometry, [popupReaction.center_lng, popupReaction.center_lat])
      .finally(() => setReactionBusy(false))
  }, [popupReaction, popupReactionRelated, submitReaction])

  const crosshairHintId = `${crosshairId}-hint`
  return <div className="map-container" onKeyDown={handleCrosshairKeyDown}>
    <div className="map-canvas" ref={containerRef} tabIndex={-1} />
    {status === 'unsupported' && <p className="map-status" role="status">{t('map.unsupported')}</p>}
    {/* A grey field with no signal read as "broken" on first visit (#54). The
        card sits in the same slot the failure message takes over, so loading
        resolves into either the map or the retry instead of vanishing. */}
    {status === 'loading' && <p className="map-status map-loading" role="status"><span className="map-loading-spinner" aria-hidden="true" />{t('map.loading')}</p>}
    {/* #74: the facade flyTo chip — same look as the initial map-loading card
        but a small pill at the top, and pointer-events none so it never
        swallows a tap meant for the map underneath. */}
    {status === 'ready' && flying && <p className="map-status map-loading map-fly-chip" role="status"><span className="map-loading-spinner" aria-hidden="true" />{t('map.loading')}</p>}
    {status === 'failed' && <div className="map-status map-failed" role="alert"><p>{t('map.failed')}</p><button type="button" className="map-reload" onClick={() => window.location.reload()}>{t('map.reload')}</button></div>}
    {/* Placement without a pointer: the crosshair marks the point Enter will
        place, and the hint names the keys, because a control that only works
        once you already knew the keys is not reachable. */}
    {status === 'ready' && (isAddingMode || reactionsEnabled) && <div className="map-crosshair-control">
      {crosshair && <p className="map-crosshair-hint" id={crosshairHintId}>{isAddingMode ? t('map.crosshairHint') : t('reaction.crosshairHint')}</p>}
      <button
        type="button"
        ref={crosshairButtonRef}
        className="map-crosshair-toggle"
        aria-pressed={crosshair}
        aria-label={crosshair ? t('map.crosshairActive') : t('map.crosshairToggle')}
        title={t('map.crosshairToggle')}
        aria-describedby={crosshair ? crosshairHintId : undefined}
        onClick={toggleCrosshair}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M12 2v5M12 17v5M2 12h5M17 12h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" />
        </svg>
      </button>
    </div>}
    {crosshair && <div className="map-crosshair-mark" aria-hidden="true" />}
    {status === 'ready' && <div className="map-report-targets">
      {reports.filter((report) => report.report_type === 'information'
        || !hiddenLevels.includes(difficultyInfo(report.difficulty).value)).map((report) => {
        const id = String(report.id)
        return <button
          key={id}
          type="button"
          className="map-report-target"
          aria-label={reportLabel(report, t)}
          ref={(node) => {
            if (node) reportButtons.current.set(id, node)
            else reportButtons.current.delete(id)
          }}
          onClick={() => {
            const anchor = anchors.get(id)
            if (anchor) openReportRef.current?.(report, anchor, { fromKeyboard: true, focus: true })
          }}
        />
      })}
    </div>}
    {popup && createPortal(
      popup.type === 'report' && popupReport
        // App always passes these handlers; the props mark them optional for other call shapes (casts only).
        ? <ReportDetails report={popupReport} onFlag={onFlag as (id: string | number, reason: string) => unknown} onHelpful={onHelpful as (id: string | number) => unknown} onConfirm={onConfirm as (id: string | number) => unknown} popupOpen />
        : popup.type === 'reference' && popupReference
          ? <ReferencePopup route={popupReference} fetchedAt={referenceFetchedAt} />
          : popup.type === 'reaction' && popupReaction
            ? <ReactionPopup good={popupReactionRelated.good} blocked={popupReactionRelated.blocked} myEmoji={popupReactionRelated.mine} busy={reactionBusy} onReact={popupReact} onCancel={popupCancel} />
            : null,
      popup.host,
    )}
    {/* 自分のリアクションのバッジ（表示専用）。aria-hidden な装飾で、読み上げは
        バッジなしでもポップアップの「取り消す」で足りる設計。 */}
    {status === 'ready' && reactionsEnabled && <div className="map-reaction-badges" aria-hidden="true">
      {groups.filter((group) => myReactions[group.segment_key]).map((group) => {
        const emoji = myReactions[group.segment_key]
        return <span
          key={group.segment_key}
          className={`map-reaction-badge ${emoji}`}
          ref={(node) => {
            if (node) badgeElements.current.set(group.segment_key, node)
            else badgeElements.current.delete(group.segment_key)
          }}
        >{REACTION_GLYPHS[emoji]}</span>
      })}
    </div>}
    {/* 長押し〜ドラッグ中の現在長チップ。ドラッグ前は範囲決定のヒントも出す。 */}
    {status === 'ready' && draft && <div className="map-reaction-draft-label" style={{ left: draft.screen[0], top: draft.screen[1] }}>
      {!draft.moved && <span>{t('reaction.drag.hint')}</span>}
      <strong>{t('reaction.drag.length', { distance: distanceLabel(segmentLengthMeters(draft.segment), language) })}</strong>
    </div>}
    {toast && <p className="map-reaction-toast" role="status">{toast}</p>}
    {picker && pickerPos && <div className="map-reaction-picker" role="dialog" aria-label={t('reaction.picker.title')} style={{ left: pickerPos.x, top: pickerPos.y }}>
      <p className="map-reaction-picker-title">{t('reaction.picker.title')}</p>
      <div className="map-reaction-picker-buttons">
        {(['good', 'blocked'] as ReactionEmoji[]).map((emoji) => (
          <button
            key={emoji}
            type="button"
            className={`map-reaction-picker-button${picker.myEmoji === emoji ? ' selected' : ''}`}
            aria-pressed={picker.myEmoji === emoji}
            aria-label={emoji === 'good' ? t('reaction.picker.goodAria') : t('reaction.picker.blockedAria')}
            disabled={picker.busy}
            onClick={() => submitReaction(emoji, picker.segment, picker.lngLat, picker.token)}
          >
            <span className="glyph" aria-hidden="true">{REACTION_GLYPHS[emoji]}</span>
            <span>{emoji === 'good' ? t('reaction.picker.good') : t('reaction.picker.blocked')}</span>
          </button>
        ))}
      </div>
      <p className="map-reaction-picker-hint">{t('reaction.picker.hint')}</p>
      {picker.captcha && <div className="map-reaction-picker-captcha">
        <span className="field-label">{t('form.captcha')}</span>
        {captchaSiteKey
          ? <HCaptcha
            ref={captchaRef}
            sitekey={captchaSiteKey}
            size="compact"
            onVerify={(token) => {
              const current = pickerRef.current
              if (!current) return
              const next = { ...current, token, captcha: false, busy: true }
              pickerRef.current = next
              setPicker(next)
              submitReaction(current.pendingEmoji, current.segment, current.lngLat, token)
            }}
            onExpire={() => { captchaRef.current?.resetCaptcha(); setPicker((current) => (current ? { ...current, token: '' } : current)) }}
            onError={() => { captchaRef.current?.resetCaptcha(); showToast(t('form.captchaFailed')) }}
          />
          : <p className="form-error">{t('form.captchaMissing')}</p>}
      </div>}
    </div>}
  </div>
}
