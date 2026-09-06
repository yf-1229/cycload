import { buildRoadGeometry, normalizeRoadGeometry, UNUSED_LABEL } from './roadGeometry.js'

const LS_KEY = 'cycload_reports'
const FLAGS_LS_KEY = 'cycload_report_flags'
const HELPFUL_LS_KEY = 'cycload_helpful_reports'
const apiEndpoint = import.meta.env.VITE_API_ENDPOINT || ''
export const isApiConfigured = Boolean(apiEndpoint)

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

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => resolve(e.target.result)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

export async function getReports() {
  if (isApiConfigured) {
    const res = await fetch(`${apiEndpoint}/api/reports`)
    if (!res.ok) throw new Error('レポートの取得に失敗しました')
    return res.json()
  }
  return readLocal()
}

async function uploadPhoto(file) {
  const formData = new FormData()
  formData.append('file', file)
  const res = await fetch(`${apiEndpoint}/api/photos/upload`, {
    method: 'POST',
    body: formData,
  })
  if (!res.ok) throw new Error('写真のアップロードに失敗しました')
  const data = await res.json()
  return data.url
}

export async function addReport({ lat, lng, difficulty, start_lat, start_lng, end_lat, end_lng, photo, roadGeometry, hcaptchaToken, reportType = 'road', category = null, title = null, description = null }) {
  if (isApiConfigured) {
    let photoUrl = null
    if (photo) {
      photoUrl = await uploadPhoto(photo)
    }

    const normalizedGeometry = buildRoadGeometry(roadGeometry)
    const res = await fetch(`${apiEndpoint}/api/reports`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({
        lat,
        lng,
        start_lat: start_lat ?? lat,
        start_lng: start_lng ?? lng,
        end_lat: end_lat ?? lat,
        end_lng: end_lng ?? lng,
        difficulty,
        photo_url: photoUrl,
        road_geometry: normalizedGeometry,
        hcaptcha_token: hcaptchaToken,
        report_type: reportType,
        category,
        title,
        description,
      }),
    })
    if (!res.ok) {
      const err = await res.json()
      throw new Error(err.error || 'レポート送信に失敗しました')
    }
    return
  }

  const photoUrl = photo ? await fileToDataUrl(photo) : null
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
    photo_url: photoUrl,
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

function withUnusedLabel(report) {
  const { points } = normalizeRoadGeometry(report.road_geometry)
  const geometryPoints =
    Array.isArray(points) && points.length > 1
      ? points
      : [
          [Number(report.start_lat ?? report.lat), Number(report.start_lng ?? report.lng)],
          [Number(report.end_lat ?? report.lat), Number(report.end_lng ?? report.lng)],
        ]
  return buildRoadGeometry(geometryPoints, UNUSED_LABEL)
}

export async function markReportsUnused(reports) {
  if (!Array.isArray(reports) || reports.length === 0) return

  if (isApiConfigured) {
    const updates = reports.map(async (report) => {
      const road_geometry = withUnusedLabel(report)
      if (!road_geometry) return
      const res = await fetch(`${apiEndpoint}/api/reports/${report.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ road_geometry }),
      })
      if (!res.ok) {
        console.warn('過去レポートのラベル更新に失敗しました:', report.id)
      }
    })
    await Promise.allSettled(updates)
    return
  }

  const stored = readLocal()
  const ids = new Set(reports.map((report) => report.id))
  const updated = stored.map((report) => {
    if (!ids.has(report.id)) return report
    return { ...report, road_geometry: withUnusedLabel(report) }
  })
  writeLocal(updated)
}
