/**
 * Unified data-access layer.
 * Uses Supabase when environment variables are configured, otherwise falls back
 * to localStorage so the prototype can be demoed without a backend.
 */
import { supabase, isSupabaseConfigured } from './supabase.js'
import { buildRoadGeometry, normalizeRoadGeometry, UNUSED_LABEL } from './roadGeometry.js'

const LS_KEY = 'cycload_reports'
const hcaptchaVerifyEndpoint =
  import.meta.env.VITE_HCAPTCHA_VERIFY_ENDPOINT ||
  (import.meta.env.VITE_SUPABASE_URL
    ? `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verify-hcaptcha`
    : '')

// ─── helpers ────────────────────────────────────────────────────────────────

function readLocal() {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) || '[]')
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

async function fetchPublicIp() {
  try {
    const response = await fetch('https://api.ipify.org?format=json')
    if (!response.ok) return null
    const data = await response.json()
    return typeof data.ip === 'string' ? data.ip : null
  } catch {
    return null
  }
}

async function verifyHcaptcha({ token, remoteip }) {
  if (!hcaptchaVerifyEndpoint) {
    throw new Error('hCaptcha検証エンドポイントが未設定です')
  }

  if (isSupabaseConfigured && !import.meta.env.VITE_HCAPTCHA_VERIFY_ENDPOINT) {
    const { error, data } = await supabase.functions.invoke('verify-hcaptcha', {
      body: { token, remoteip },
    })
    if (error) throw error
    if (!data?.success) throw new Error('hCaptcha認証に失敗しました')
    return
  }

  const headers = { 'Content-Type': 'application/json' }
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY
  if (anonKey && hcaptchaVerifyEndpoint.includes('/functions/v1/')) {
    headers.Authorization = 'Bearer ' + anonKey
  }

  const response = await fetch(hcaptchaVerifyEndpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ token, remoteip }),
  })
  if (!response.ok) throw new Error('hCaptcha検証API呼び出しに失敗しました')

  const result = await response.json()
  if (!result?.success) throw new Error('hCaptcha認証に失敗しました')
}

// ─── public API ─────────────────────────────────────────────────────────────

/**
 * Fetch all reports ordered by newest first.
 * Returns an array of report objects.
 */
export async function getReports() {
  if (isSupabaseConfigured) {
    const { data, error } = await supabase
      .from('reports')
      .select('*')
      .order('created_at', { ascending: false })
    if (error) throw error
    return data || []
  }

  return readLocal()
}

/**
 * Save a new report.
 * @param {object} params
 * @param {number} params.lat
 * @param {number} params.lng
 * @param {number} params.difficulty  1-10
 * @param {number} params.start_lat
 * @param {number} params.start_lng
 * @param {number} params.end_lat
 * @param {number} params.end_lng
 * @param {File|null} params.photo
 * @param {Array|null} params.roadGeometry  [[lat,lng], ...]
 * @param {string} params.hcaptchaToken
 */
export async function addReport({ lat, lng, difficulty, start_lat, start_lng, end_lat, end_lng, photo, roadGeometry, hcaptchaToken }) {
  if (!hcaptchaToken) {
    throw new Error('hCaptcha認証に失敗しました')
  }

  const ipAddress = await fetchPublicIp()
  await verifyHcaptcha({ token: hcaptchaToken, remoteip: ipAddress })

  if (isSupabaseConfigured) {
    let photoUrl = null

    if (photo) {
      // Sanitize filename: keep only alphanumeric, dots, dashes, underscores
      const safeName = photo.name.replace(/[^a-zA-Z0-9._-]/g, '_')
      const fileName = `${Date.now()}-${safeName}`
      const { data: uploadData, error: uploadErr } = await supabase.storage
        .from('photos')
        .upload(fileName, photo, { upsert: false })

      if (!uploadErr && uploadData) {
        const { data: urlData } = supabase.storage
          .from('photos')
          .getPublicUrl(uploadData.path)
        photoUrl = urlData.publicUrl
      }
    }

    const normalizedGeometry = buildRoadGeometry(roadGeometry)
    const { error } = await supabase.from('reports').insert({
      lat,
      lng,
      start_lat: start_lat ?? lat,
      start_lng: start_lng ?? lng,
      end_lat: end_lat ?? lat,
      end_lng: end_lng ?? lng,
      difficulty,
      photo_url: photoUrl,
      road_geometry: normalizedGeometry,
      ip_address: ipAddress,
    })

    if (error) throw error
  } else {
    // localStorage fallback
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
      ip_address: ipAddress,
      created_at: new Date().toISOString(),
    }
    const reports = readLocal()
    reports.unshift(report)
    writeLocal(reports)
  }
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

/**
 * Mark older reports as unused when recent averages diverge.
 * @param {Array} reports
 */
export async function markReportsUnused(reports) {
  if (!Array.isArray(reports) || reports.length === 0) return

  if (isSupabaseConfigured) {
    for (const report of reports) {
      const road_geometry = withUnusedLabel(report)
      if (!road_geometry) continue
      const { error } = await supabase
        .from('reports')
        .update({ road_geometry })
        .eq('id', report.id)
      if (error) {
        console.warn('過去レポートのラベル更新に失敗しました:', error)
      }
    }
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
