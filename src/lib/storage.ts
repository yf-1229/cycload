import { buildRoadGeometry } from './roadGeometry.ts'
import { RECENT_REACTION_DAYS, aggregateReactions, parseReactionGeometry, popularReactions, reactionCenter, segmentKeyForGeometry, type PopularReaction, type ReactionEmoji, type ReactionGroup, type ReactionRow } from './reactions.ts'
import { t } from './i18n.ts'
import { configuredApiEndpoint } from './apiEndpoint.ts'
import type { Bounds, LatLngTuple, RoadGeometry } from './types.ts'

const LS_KEY = 'cycload_reports'
const FLAGS_LS_KEY = 'cycload_report_flags'
const HELPFUL_LS_KEY = 'cycload_helpful_reports'
const CONFIRMED_LS_KEY = 'cycload_confirmed_reports'
const REACTIONS_LS_KEY = 'cycload_reactions'
// 本番ビルドでは未設定時に本番エンドポイントがデフォルトになる
// (apiEndpoint.ts)。VITE_API_ENDPOINT=demo で明示的にデモモードにできる。
const apiEndpoint = configuredApiEndpoint()
const REQUEST_TIMEOUT_MS = 15000
export const isApiConfigured = Boolean(apiEndpoint)
try { localStorage.removeItem('cycload_auth_token') } catch { /* Storage may be unavailable in private browsing. */ }
// The moderation screen used to keep a shared admin token here. The Worker no
// longer accepts one, and a stale copy is a credential sitting in a readable
// place, so it goes on the same import-time sweep.
try { sessionStorage.removeItem('cycload_admin_token') } catch { /* Storage may be unavailable in private browsing. */ }

function readLocal(key = LS_KEY) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function writeLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Quota exhaustion or a blocked storage partition must not break the app.
  }
}

/**
 * Cloudflare error pages, WAF blocks and 5xx responses are HTML, so parsing the
 * body can fail. Without this guard the user sees a raw SyntaxError instead of
 * a Japanese message.
 */
async function readError(res: Response, fallback: string) {
  try {
    const data = await res.json()
    return new Error(data?.error || fallback)
  } catch {
    return new Error(fallback)
  }
}

async function apiRequest(path: string, init: RequestInit = {}) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  try {
    return await fetch(`${apiEndpoint}${path}`, { ...init, signal })
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error
    throw new Error(t('storage.offline'))
  }
}

/**
 * The basemap style is remote configuration, shared with the Android client:
 * `/api/health` advertises `features.map_style_url` so the provider can move
 * without a frontend rebuild. Only an http(s) URL is accepted — the value ends
 * up as a MapLibre style URL, so it is a trust boundary even though it comes
 * from our own Worker. Demo mode (and any failure) falls back to the built-in
 * OpenFreeMap style in the caller.
 */
export async function getMapStyleUrl() {
  if (!isApiConfigured) return null
  try {
    const res = await apiRequest('/api/health')
    if (!res.ok) return null
    const data = await res.json()
    const candidate = data?.features?.map_style_url
    if (typeof candidate !== 'string') return null
    const url = new URL(candidate)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

// The hCaptcha site key is a public value, so it travels the same remote-
// configuration path as the map style: /api/health advertises
// `features.hcaptcha_site_key` (the Worker's HCAPTCHA_SITE_KEY secret-bucket
// value) and a build-time VITE_HCAPTCHA_SITE_KEY wins when set. One in-flight
// request is shared by every caller; only a resolved key is cached, so a
// transient health failure is retried on the next call. null means "no key
// available" — callers keep their required-check and stop the submission
// (fail-closed), never skip the captcha.
let hcaptchaSiteKeyPromise: Promise<string | null> | null = null

export function getHcaptchaSiteKey(): Promise<string | null> {
  const envKey = import.meta.env?.VITE_HCAPTCHA_SITE_KEY
  if (typeof envKey === 'string' && envKey) return Promise.resolve(envKey)
  if (!isApiConfigured) return Promise.resolve(null)
  if (!hcaptchaSiteKeyPromise) {
    hcaptchaSiteKeyPromise = (async () => {
      try {
        const res = await apiRequest('/api/health')
        if (!res.ok) return null
        const data = await res.json()
        const candidate = data?.features?.hcaptcha_site_key
        return typeof candidate === 'string' && candidate ? candidate : null
      } catch {
        return null
      }
    })().then((key) => {
      if (!key) hcaptchaSiteKeyPromise = null
      return key
    })
  }
  return hcaptchaSiteKeyPromise
}

export async function getReports({ bounds, cursor, limit = 200 }: { bounds?: Bounds; cursor?: string | null; limit?: number } = {}) {
  if (isApiConfigured) {
    const params = new URLSearchParams({ limit: String(limit) })
    if (bounds) Object.entries(bounds).forEach(([key, value]) => params.set(key, String(value)))
    if (cursor) params.set('cursor', cursor)
    const res = await apiRequest(`/api/reports?${params}`)
    if (!res.ok) throw await readError(res, t('storage.loadFailed'))
    return res.json()
  }
  const reports = readLocal().map((report) => report.report_type !== 'information' && report.difficulty_level == null
    ? { ...report, difficulty: Number(report.difficulty) <= 2 ? 0 : Number(report.difficulty) <= 4 ? 1 : Number(report.difficulty) <= 6 ? 2 : Number(report.difficulty) <= 8 ? 3 : 4 }
    : report)
    .filter((report) => !bounds || (report.lat >= bounds.south && report.lat <= bounds.north && report.lng >= bounds.west && report.lng <= bounds.east))
  const offset = Number(cursor || 0)
  return { reports: reports.slice(offset, offset + limit), next_cursor: offset + limit < reports.length ? String(offset + limit) : null }
}

export async function addReport({ lat, lng, difficulty, start_lat, start_lng, end_lat, end_lng, roadGeometry, reportType = 'road', category = null, title = null, description = null, hcaptchaToken = '' }: {
  lat: number
  lng: number
  // null for information reports (they carry no level); stored as the legacy
  // `difficulty` field only — `difficulty_level` is derived separately below.
  difficulty: number | null
  start_lat?: number | null
  start_lng?: number | null
  end_lat?: number | null
  end_lng?: number | null
  roadGeometry?: RoadGeometry
  reportType?: string
  category?: string | null
  title?: string | null
  description?: string | null
  hcaptchaToken?: string
}) {
  if (isApiConfigured) {
    const normalizedGeometry = buildRoadGeometry(roadGeometry)
    const formData = new FormData()
    formData.append('report', JSON.stringify({
      lat,
      lng,
      start_lat: start_lat ?? lat,
      start_lng: start_lng ?? lng,
      end_lat: end_lat ?? lat,
      end_lng: end_lng ?? lng,
      difficulty,
      road_geometry: normalizedGeometry,
      report_type: reportType,
      category,
      title,
      description,
    }))
    formData.append('hcaptcha_token', hcaptchaToken)
    const res = await apiRequest('/api/reports', {
      method: 'POST',
      body: formData,
    })
    if (!res.ok) throw await readError(res, t('storage.submitFailed'))
    return
  }

  const normalizedGeometry = buildRoadGeometry(roadGeometry)
  const createdAt = new Date().toISOString()
  const report = {
    id: crypto.randomUUID(),
    lat,
    lng,
    start_lat: start_lat ?? lat,
    start_lng: start_lng ?? lng,
    end_lat: end_lat ?? lat,
    end_lng: end_lng ?? lng,
    difficulty,
    difficulty_level: reportType === 'road' ? difficulty : 0,
    confirmation_count: 1,
    // Mirrors the Worker: the submitter's own automatic confirmation is the
    // latest at creation time. Demo mode has no 30-day cron, so this never
    // expires here — the popup shows the age, not the expiry.
    last_confirmed_at: createdAt,
    road_geometry: normalizedGeometry,
    ip_address: null,
    created_at: createdAt,
    report_type: reportType,
    category,
    title,
    description,
  }
  const reports = readLocal()
  reports.unshift(report)
  writeLocal(LS_KEY, reports)
}

export async function confirmReport(reportId: string) {
  if (isApiConfigured) {
    const res = await apiRequest(`/api/reports/${encodeURIComponent(reportId)}/confirm`, { method: 'POST' })
    if (!res.ok) throw await readError(res, t('storage.confirmFailed'))
    return (await res.json()).confirmation_count
  }
  const reports = readLocal(), report = reports.find((item) => item.id === reportId)
  if (!report) throw new Error(t('storage.reportNotFound'))
  // Mirror the worker's UNIQUE(report_id, confirmer_id): one person can confirm a
  // report once, otherwise demo mode lets anyone mark their own post as verified.
  const confirmed = readLocal(CONFIRMED_LS_KEY)
  if (!confirmed.includes(reportId)) {
    confirmed.push(reportId)
    report.confirmation_count = Number(report.confirmation_count || 1) + 1
    report.last_confirmed_at = new Date().toISOString()
    writeLocal(CONFIRMED_LS_KEY, confirmed)
    writeLocal(LS_KEY, reports)
  }
  return Number(report.confirmation_count || 0)
}

export async function flagReport(reportId: string, reason: string) {
  if (isApiConfigured) {
    const res = await apiRequest(`/api/reports/${encodeURIComponent(reportId)}/flags`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ reason }),
    })
    if (!res.ok) throw await readError(res, t('storage.flagFailed'))
    return
  }
  const flags = readLocal(FLAGS_LS_KEY)
  flags.push({ id: crypto.randomUUID(), report_id: reportId, reason, created_at: new Date().toISOString(), status: 'queued' })
  writeLocal(FLAGS_LS_KEY, flags)
}

export async function markHelpful(reportId: string) {
  if (isApiConfigured) {
    const res = await apiRequest(`/api/reports/${encodeURIComponent(reportId)}/helpful`, { method: 'POST' })
    if (!res.ok) throw await readError(res, t('storage.sendFailed'))
    return (await res.json()).helpful_count
  }

  const reports = readLocal()
  const report = reports.find((item) => item.id === reportId && item.report_type === 'information')
  if (!report) throw new Error(t('storage.infoNotFound'))
  const marked = readLocal(HELPFUL_LS_KEY)
  if (!marked.includes(reportId)) {
    marked.push(reportId)
    report.helpful_count = Number(report.helpful_count || 0) + 1
    writeLocal(HELPFUL_LS_KEY, marked)
    writeLocal(LS_KEY, reports)
  }
  return Number(report.helpful_count || 0)
}

/**
 * Place search. The Worker proxies Nominatim because that service requires an
 * identifying User-Agent (which a browser cannot set) and a per-IP cap our
 * Worker already enforces. Demo mode has no upstream, so it answers with an
 * empty list and the caller says so instead of pretending nothing was found.
 */
export async function searchPlaces(query: string, { signal }: { signal?: AbortSignal } = {}) {
  if (!isApiConfigured) return { results: [], demo: true }
  const params = new URLSearchParams({ q: query })
  const res = await apiRequest(`/api/geocode?${params}`, { signal })
  // The upstream's own error text is never shown: a proxy answering `Not found`
  // is not something a rider can act on. A missing endpoint (an older Worker
  // deploy) and a spent rate limit each get a sentence that says what to do.
  // A 503 means the Worker itself is missing a secret (IP_HASH_SECRET): that is
  // an operator-side configuration gap, not something the rider can fix, so it
  // gets the same "unavailable" wording instead of the raw server message.
  if (res.status === 429) throw new Error(t('search.rateLimited'))
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 503) throw new Error(t('search.unavailable'))
  if (!res.ok) throw await readError(res, t('search.error'))
  const data = await res.json()
  return { results: Array.isArray(data?.results) ? data.results : [], demo: false }
}

// A 401 means the session is gone rather than that the request was wrong, so the
// screen can offer a login instead of printing a message it cannot act on.
async function adminError(res: Response, fallback: string) {
  const error = await readError(res, fallback) as Error & { status: number }
  error.status = res.status
  return error
}

// The moderation screen holds no credential: the session is an HttpOnly cookie
// the Worker issued once a code mailed to ADMIN_EMAIL was entered, so these calls
// carry no Authorization header and never read one from storage. They are
// same-origin by design — a cookie is not attached to the Worker's other origins,
// so the screen is used on the deployed host rather than a dev server.
export async function getFlaggedReports() {
  const res = await apiRequest('/api/admin/flags')
  if (!res.ok) throw await adminError(res, t('storage.flagsFailed'))
  return res.json()
}

export async function moderateReport(reportId: string, action: string) {
  const res = await apiRequest(`/api/admin/reports/${encodeURIComponent(reportId)}/moderate`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ action }),
  })
  if (!res.ok) throw await adminError(res, t('storage.moderationFailed'))
}

// The login form is a page the Worker renders and posts back to, so the screen
// only ever links to it: there is no code field in the React app.
export function getAdminLoginUrl() {
  return `${apiEndpoint}/admin/login`
}

export async function logoutAdmin() {
  await apiRequest('/api/admin/auth/logout', { method: 'POST' })
}

// --- 道のリアクション（👍 good / ✗ blocked） ---
// Worker の /api/reactions と同じレスポンス形を返す。デモモード（API未設定）は
// localStorage (cycload_reactions) に自分の票を保存し、付け替え・取り消し・集計形
// まで同じ形で動く。

export interface ReactionPostResult {
  segment_key: string
  emoji: ReactionEmoji
  geometry: LatLngTuple[]
  center_lat: number
  center_lng: number
  count: number
  recent_count: number
  mine: boolean
}

export interface ReactionsPage {
  reactions: ReactionGroup[]
  truncated: boolean
}

export interface PopularReactionsPage {
  reactions: PopularReaction[]
  truncated: boolean
}

/**
 * readError は status を落としてしまうが、リアクションの呼び出し側は 428
 * (captcha_required) を他の失敗と判別する必要がある。adminError と同じ流儀で
 * status を、加えて captcha_required フラグをエラーに付ける。
 */
async function reactionError(res: Response, fallback: string) {
  let message = fallback
  let captchaRequired = false
  try {
    const data = await res.json()
    if (typeof data?.error === 'string') message = data.error
    captchaRequired = data?.captcha_required === true
  } catch {
    // Non-JSON (HTML) error body: keep the fallback message.
  }
  const error = new Error(message) as Error & { status: number; captchaRequired: boolean }
  error.status = res.status
  error.captchaRequired = captchaRequired
  return error
}

function readLocalReactions(): ReactionRow[] {
  return readLocal(REACTIONS_LS_KEY) as ReactionRow[]
}

/** 地図範囲内のリアクションを集計済みグループで返す。 */
export async function fetchReactions(bounds?: Bounds): Promise<ReactionsPage> {
  if (isApiConfigured) {
    const params = new URLSearchParams()
    if (bounds) Object.entries(bounds).forEach(([key, value]) => params.set(key, String(value)))
    const res = await apiRequest(`/api/reactions?${params}`)
    if (!res.ok) throw await reactionError(res, t('storage.loadFailed'))
    const data = await res.json()
    return { reactions: Array.isArray(data?.reactions) ? data.reactions : [], truncated: Boolean(data?.truncated) }
  }
  // Worker と同じく中心点のbboxで絞ってから集計する。
  const rows = readLocalReactions().filter((row) => !bounds
    || (row.center_lat >= bounds.south && row.center_lat <= bounds.north && row.center_lng >= bounds.west && row.center_lng <= bounds.east))
  return { reactions: aggregateReactions(rows), truncated: false }
}

/** 「近くの人気の道」（👍のみ）を返す。 */
export async function fetchPopularReactions(lat: number, lng: number, limit = 50, radiusMeters = 5000): Promise<PopularReactionsPage> {
  if (isApiConfigured) {
    const params = new URLSearchParams({ lat: String(lat), lng: String(lng), limit: String(limit) })
    const res = await apiRequest(`/api/reactions/popular?${params}`)
    if (!res.ok) throw await reactionError(res, t('storage.loadFailed'))
    const data = await res.json()
    return { reactions: Array.isArray(data?.reactions) ? data.reactions : [], truncated: Boolean(data?.truncated) }
  }
  const groups = aggregateReactions(readLocalReactions())
  return { reactions: popularReactions(groups, { lat, lng }, limit, radiusMeters), truncated: false }
}

/**
 * 区間に 👍/✗ を付ける。同じ区間の再投稿は付け替え（1人1区間1票）として扱う。
 * hCaptcha が必要な場合 (428) はエラーに status=428 と captchaRequired=true が付く。
 */
export async function postReaction(emoji: ReactionEmoji, geometry: LatLngTuple[], hcaptchaToken = ''): Promise<ReactionPostResult> {
  if (isApiConfigured) {
    const res = await apiRequest('/api/reactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji, geometry, hcaptcha_token: hcaptchaToken || undefined }),
    })
    if (!res.ok) throw await reactionError(res, t('storage.submitFailed'))
    return res.json()
  }
  // デモモード: segment_key はサーバーと同じくジオメトリから再計算する。
  const points = parseReactionGeometry(geometry)
  const segmentKey = segmentKeyForGeometry(geometry)
  if (!points || !segmentKey) throw new Error(t('storage.submitFailed'))
  const center = reactionCenter(points)
  const createdAt = new Date().toISOString()
  const rows = readLocalReactions()
  const row: ReactionRow = { segment_key: segmentKey, emoji, geometry: points, center_lat: center.center_lat, center_lng: center.center_lng, created_at: createdAt }
  const existingIndex = rows.findIndex((item) => item.segment_key === segmentKey)
  if (existingIndex >= 0) rows[existingIndex] = row
  else rows.unshift(row)
  writeLocal(REACTIONS_LS_KEY, rows)
  // Worker の stats と同じく、同じ segment_key × emoji の行数を返す。
  const same = rows.filter((item) => item.segment_key === segmentKey && item.emoji === emoji)
  const recentCutoff = Date.now() - RECENT_REACTION_DAYS * 24 * 60 * 60 * 1000
  return {
    segment_key: segmentKey,
    emoji,
    geometry: points,
    center_lat: center.center_lat,
    center_lng: center.center_lng,
    count: same.length,
    recent_count: same.filter((item) => new Date(item.created_at).getTime() >= recentCutoff).length,
    mine: true,
  }
}

/** 自分の票を取り消す。自分の票が無くても成功（冪等）として同じ形を返す。 */
export async function deleteReaction(segmentKey: string): Promise<{ segment_key: string; count: number; mine: boolean }> {
  if (isApiConfigured) {
    const res = await apiRequest(`/api/reactions/${encodeURIComponent(segmentKey)}`, { method: 'DELETE' })
    if (!res.ok) throw await reactionError(res, t('storage.sendFailed'))
    return res.json()
  }
  const rows = readLocalReactions()
  writeLocal(REACTIONS_LS_KEY, rows.filter((item) => item.segment_key !== segmentKey))
  return { segment_key: segmentKey, count: 0, mine: false }
}
