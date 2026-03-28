/**
 * Unified data-access layer.
 * Uses Supabase when environment variables are configured, otherwise falls back
 * to localStorage so the prototype can be demoed without a backend.
 */
import { supabase, isSupabaseConfigured } from './supabase.js'

const LS_KEY = 'cycload_reports'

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
 * @param {File|null} params.photo
 * @param {Array|null} params.roadGeometry  [[lat,lng], ...]
 */
export async function addReport({ lat, lng, difficulty, photo, roadGeometry }) {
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

    const { error } = await supabase.from('reports').insert({
      lat,
      lng,
      difficulty,
      photo_url: photoUrl,
      road_geometry: roadGeometry,
    })

    if (error) throw error
  } else {
    // localStorage fallback
    const photoUrl = photo ? await fileToDataUrl(photo) : null
    const report = {
      id: crypto.randomUUID(),
      lat,
      lng,
      difficulty,
      photo_url: photoUrl,
      road_geometry: roadGeometry,
      created_at: new Date().toISOString(),
    }
    const reports = readLocal()
    reports.unshift(report)
    writeLocal(reports)
  }
}
