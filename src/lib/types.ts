// Shared domain types for the cycload frontend. These describe the shapes the
// Worker returns (D1 rows serialized to JSON) and the demo-mode localStorage
// copies, which mirror them field for field.

export interface LatLng {
  lat: number
  lng: number
}

/** GeoJSON-style coordinate pair, `[lat, lng]` as used by map engines and GPX. */
export type LatLngTuple = [number, number]

/** A GPX track point: coordinates plus an epoch-ms timestamp (null when the point has none). */
export interface TrackPoint {
  lat: number
  lng: number
  time: number | null
}

/** A slowed/stopped stretch of a ride log, offered as a road-report candidate (rideLog.ts). */
export interface RideReportCandidate {
  kind: 'stop' | 'slow'
  start: LatLng
  end: LatLng
  startTime: number
  endTime: number
  distanceMeters: number
  durationSeconds: number
  averageSpeedKmh: number
  points: LatLng[]
}

/** Anything the distance helpers accept: a `{lat, lng}` object or a `[lat, lng]` pair. */
export type AnyPoint = LatLngTuple | { lat?: unknown; lng?: unknown; lon?: unknown } | null | undefined

/** Stored `road_geometry`: a plain point array or `{ points, usage_label }`. Points may be malformed. */
export type RoadGeometry = unknown

/** Anything getRoadPoints()/roadsOverlap() can read geometry from (a Report, or a synthetic candidate). */
export interface RoadGeometrySource {
  road_geometry?: RoadGeometry
  start_lat?: number | null
  start_lng?: number | null
  end_lat?: number | null
  end_lng?: number | null
  lat?: number
  lng?: number
}

export type ReportType = 'road' | 'information'

export interface Report {
  id: string
  lat: number
  lng: number
  start_lat?: number | null
  start_lng?: number | null
  end_lat?: number | null
  end_lng?: number | null
  /** Legacy demo-mode field; the Worker stores `difficulty_level`. */
  difficulty?: number | string | null
  difficulty_level?: number | null
  confirmation_count?: number
  last_confirmed_at?: string | null
  road_geometry?: RoadGeometry
  ip_address?: string | null
  created_at?: string
  report_type?: ReportType | string
  category?: string | null
  title?: string | null
  description?: string | null
  helpful_count?: number
  status?: string
  analysis?: unknown
  /** Set by aggregateReports(): the group's mean difficulty, rounded. */
  average_difficulty?: number | null
  /** Mean difficulty of the recent selection, rounded; null when there is none. */
  recent_average?: number | null
  reports_count?: number
  recent_count?: number
  discarded_count?: number
  is_aggregated?: boolean
  /** The individual reports that were merged into this one. */
  source_reports?: Report[]
}

export interface Bounds {
  south: number
  west: number
  north: number
  east: number
}

export interface ReportsPage {
  reports: Report[]
  next_cursor: string | null
}

export interface PlaceResult {
  id: string | number
  name: string
  context?: string
  lat: number
  lng: number
}

export interface PlaceSearchResponse {
  results: PlaceResult[]
  demo?: boolean
}

/** A waypoint on a planned route. `auto` marks router/detour-inserted filler points. */
export interface RoutePoint extends LatLng {
  auto?: boolean
  detour?: boolean
}

export type DifficultyLevel = 0 | 1 | 2 | 3 | 4

export interface DifficultyLevelInfo {
  value: number
  labelKey: string
  descriptionKey: string
  color: string
}

export type Language = 'ja' | 'en'

export type Theme = 'light' | 'dark'

/** Minimal storage surface the pure helpers accept (localStorage-compatible). */
export interface KeyValueStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem?: (key: string) => void
}

/** Build-time env values the modules read through `import.meta.env`. */
export interface BuildEnv {
  VITE_ROUTER_URL?: string
  VITE_API_ENDPOINT?: string
  /** Google AdSense publisher ID (ca-pub-…); unset/malformed → PR fallback, no ad script. */
  VITE_ADSENSE_PUBLISHER_ID?: string
  /** Numeric slot ID of the first manual home-page ad unit. */
  VITE_ADSENSE_SLOT_HOME_1?: string
  /** Numeric slot ID of the second manual home-page ad unit. */
  VITE_ADSENSE_SLOT_HOME_2?: string
}

/** One line of a reference layer (OSM bicycle infrastructure or public open data). */
export interface ReferenceRoute {
  id: string
  points: LatLngTuple[]
  kind: string
  name: string | null
  tags: Record<string, unknown>
  source: string
  observed_at?: string | null
}

export type CyclewayKind =
  | 'dedicated' | 'track' | 'lane' | 'shared' | 'shared_path'
  | 'bicycle_road' | 'route' | 'extra' | 'other'

/** One OSRM route step as the arterial-share estimate reads it. */
export interface OsrmStep {
  ref?: unknown
  name?: unknown
  distance?: unknown
}

/** A router alternative: resolved geometry plus the metadata the sheet shows. */
export interface RouteCandidate {
  points: LatLngTuple[]
  distance?: number | null
  duration?: number | null
  summary?: string
  steps?: OsrmStep[]
}

export type RouteEditReason = 'too-many' | 'too-short' | 'duplicate' | 'bad-drop' | 'bad-index' | 'bad-point' | 'no-start'

/** Result of a route-list edit: the list plus why a refused edit was refused. */
export interface RouteEditResult {
  ok: boolean
  reason?: RouteEditReason
  points: RoutePoint[]
  added?: number
  required?: number
}

/** A direction mark / drag handle along a drawn route. */
export interface RouteMark {
  lat: number
  lng: number
  bearing?: number
}

/** A report found on a drawn route, with its clamped difficulty. */
export interface RouteReportHit {
  report: Report
  difficulty: number
  level: DifficultyLevelInfo
}

/** A suggested detour waypoint around a blocking report. */
export interface DetourSuggestion {
  point: LatLng
  difficulty: number
  level: DifficultyLevelInfo
  reportIds: string[]
  distanceFromRoute: number
  alongRoute: number
}

/** One coverage-grid rectangle. */
export interface CoverageCell {
  south: number
  west: number
  north: number
  east: number
  count: number
}

/** One cluster point of the low-zoom coverage summary. */
export interface ClusterPoint {
  lat: number
  lng: number
  count: number
  difficulty: number
  color: string
}

/** A queued moderation flag as /api/admin/flags returns it. */
export interface AdminFlag {
  flag_id: string
  report_id: string
  reason: string
  flagged_at: string
  report_type?: string
  category?: string | null
  title?: string | null
  description?: string | null
  lat?: number
  lng?: number
  created_at?: string
  moderation_status?: string
  analysis?: unknown
}

/** A flow rail step (flowSteps.ts). */
export interface FlowStep {
  no: string
  label: string
  state: 'done' | 'current' | 'todo'
}

/** The `t(key, params?)` translation signature shared by the pure helpers. */
export type TranslateFn = (key: string, params?: Record<string, unknown>) => string

/** A MapLibre-style map object as mapStyle.ts touches it. */
export interface MapStyleLayer {
  id: string
  type?: string
  paint?: Record<string, unknown>
}

export interface MapStyleLike {
  getStyle?: () => { layers?: MapStyleLayer[] } | undefined
  getPaintProperty: (layerId: string, property: string) => unknown
  setPaintProperty: (layerId: string, property: string, value: unknown) => void
}

/** An original paint value saved before dark mode repaints a layer. */
export interface PaintOverride {
  id: string
  property: string
  value: unknown
}

/** GeoJSON shapes read from the static reference file. */
export interface GeoJsonGeometry {
  type?: string
  coordinates?: unknown
}

export interface GeoJsonFeature {
  geometry?: GeoJsonGeometry | null
  properties?: Record<string, unknown> | null
}

export interface GeoJsonFeatureCollection {
  type?: string
  features?: GeoJsonFeature[]
}
