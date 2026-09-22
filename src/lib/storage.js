import { buildRoadGeometry } from './roadGeometry.js'

const LS_KEY = 'cycload_reports'
const FLAGS_LS_KEY = 'cycload_report_flags'
const HELPFUL_LS_KEY = 'cycload_helpful_reports'
const AUTH_LS_KEY = 'cycload_auth_token'
const apiEndpoint = import.meta.env?.VITE_API_ENDPOINT || ''
export const isApiConfigured = Boolean(apiEndpoint)

const authHeaders = () => {
  const token = localStorage.getItem(AUTH_LS_KEY)
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export function setAuthToken(token) {
  if (token) localStorage.setItem(AUTH_LS_KEY, token)
  else localStorage.removeItem(AUTH_LS_KEY)
}

export function getGoogleLoginUrl() {
  const state = crypto.randomUUID()
  sessionStorage.setItem('cycload_oauth_state', state)
  return `${apiEndpoint}/api/auth/google?client_state=${encodeURIComponent(state)}`
}

export async function getCurrentUser() {
  if (!isApiConfigured || !localStorage.getItem(AUTH_LS_KEY)) return null
  const res = await fetch(`${apiEndpoint}/api/auth/me`, { headers: authHeaders() })
  if (res.status === 401) { setAuthToken(null); return null }
  if (!res.ok) throw new Error('アカウント情報を取得できませんでした')
  return (await res.json()).user
}

export async function requestEmailCode(email, purpose, hcaptchaToken = '') {
  const res = await fetch(`${apiEndpoint}/api/auth/email/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, purpose, hcaptcha_token: hcaptchaToken }),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '認証メールを送信できませんでした')
}

export async function verifyEmailCode(email, purpose, code) {
  const res = await fetch(`${apiEndpoint}/api/auth/email/verify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, purpose, code }),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '確認コードが正しくありません')
  setAuthToken(data.token)
  return data.user
}

export async function logout() {
  try {
    if (isApiConfigured) await fetch(`${apiEndpoint}/api/auth/logout`, { method: 'POST', headers: authHeaders() })
  } catch { /* Local logout still succeeds while offline. */ }
  setAuthToken(null)
}

export async function getMyReports() {
  const res = await fetch(`${apiEndpoint}/api/me/reports`, { headers: authHeaders() })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '投稿履歴を取得できませんでした')
  return data.reports
}

export async function deleteAccount() {
  const res = await fetch(`${apiEndpoint}/api/me`, { method: 'DELETE', headers: authHeaders() })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'アカウントを削除できませんでした')
  setAuthToken(null)
}

function readLocal(key = LS_KEY) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function writeLocal(reports) {
  localStorage.setItem(LS_KEY, JSON.stringify(reports))
}

export async function getReports({ bounds, cursor, limit = 200 } = {}) {
  if (isApiConfigured) {
    const params = new URLSearchParams({ limit })
    if (bounds) Object.entries(bounds).forEach(([key, value]) => params.set(key, value))
    if (cursor) params.set('cursor', cursor)
    const res = await fetch(`${apiEndpoint}/api/reports?${params}`)
    if (!res.ok) throw new Error('レポートの取得に失敗しました')
    return res.json()
  }
  const reports = readLocal().map((report) => report.report_type !== 'information' && report.difficulty_level == null
    ? { ...report, difficulty: Number(report.difficulty) <= 2 ? 0 : Number(report.difficulty) <= 4 ? 1 : Number(report.difficulty) <= 6 ? 2 : Number(report.difficulty) <= 8 ? 3 : 4 }
    : report)
    .filter((report) => !bounds || (report.lat >= bounds.south && report.lat <= bounds.north && report.lng >= bounds.west && report.lng <= bounds.east))
  const offset = Number(cursor || 0)
  return { reports: reports.slice(offset, offset + limit), next_cursor: offset + limit < reports.length ? String(offset + limit) : null }
}

export async function addReport({ lat, lng, difficulty, start_lat, start_lng, end_lat, end_lng, roadGeometry, reportType = 'road', category = null, title = null, description = null }) {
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
    const res = await fetch(`${apiEndpoint}/api/reports`, {
      method: 'POST',
      headers: authHeaders(),
      body: formData,
    })
    if (!res.ok) {
      const err = await res.json()
      throw new Error(err.error || 'レポート送信に失敗しました')
    }
    return
  }

  const normalizedGeometry = buildRoadGeometry(roadGeometry)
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
    road_geometry: normalizedGeometry,
    ip_address: null,
    created_at: new Date().toISOString(),
    report_type: reportType,
    category,
    title,
    description,
  }
  const reports = readLocal()
  reports.unshift(report)
  writeLocal(reports)
}

export async function confirmReport(reportId) {
  if (isApiConfigured) {
    const res = await fetch(`${apiEndpoint}/api/reports/${encodeURIComponent(reportId)}/confirm`, { method: 'POST' })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || '確認に失敗しました')
    return data.confirmation_count
  }
  const reports = readLocal(), report = reports.find((item) => item.id === reportId)
  if (!report) throw new Error('投稿が見つかりません')
  report.confirmation_count = Number(report.confirmation_count || 1) + 1
  writeLocal(reports)
  return report.confirmation_count
}

export async function flagReport(reportId, reason) {
  if (isApiConfigured) {
    const res = await fetch(`${apiEndpoint}/api/reports/${encodeURIComponent(reportId)}/flags`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ reason }),
    })
    if (!res.ok) throw new Error((await res.json()).error || '通報に失敗しました')
    return
  }
  const flags = readLocal(FLAGS_LS_KEY)
  flags.push({ id: crypto.randomUUID(), report_id: reportId, reason, created_at: new Date().toISOString(), status: 'queued' })
  localStorage.setItem(FLAGS_LS_KEY, JSON.stringify(flags))
}

export async function markHelpful(reportId) {
  if (isApiConfigured) {
    const res = await fetch(`${apiEndpoint}/api/reports/${encodeURIComponent(reportId)}/helpful`, { method: 'POST' })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || '送信に失敗しました')
    return data.helpful_count
  }

  const reports = readLocal()
  const report = reports.find((item) => item.id === reportId && item.report_type === 'information')
  if (!report) throw new Error('情報が見つかりません')
  const marked = readLocal(HELPFUL_LS_KEY)
  if (!marked.includes(reportId)) {
    marked.push(reportId)
    report.helpful_count = Number(report.helpful_count || 0) + 1
    localStorage.setItem(HELPFUL_LS_KEY, JSON.stringify(marked))
    writeLocal(reports)
  }
  return Number(report.helpful_count || 0)
}

export async function getFlaggedReports(adminToken) {
  const res = await fetch(`${apiEndpoint}/api/admin/flags`, { headers: { Authorization: `Bearer ${adminToken}` } })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '通報一覧の取得に失敗しました')
  return data
}

export async function moderateReport(reportId, action, adminToken) {
  const res = await fetch(`${apiEndpoint}/api/admin/reports/${encodeURIComponent(reportId)}/moderate`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action }),
  })
  if (!res.ok) throw new Error((await res.json()).error || '管理操作に失敗しました')
}
