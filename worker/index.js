import { MAX_ROAD_METERS, MAX_ROAD_POINTS, distanceMeters, pathDistanceMeters } from '../src/lib/distance.js'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

const MAX_SUBMISSION_BYTES = 128 * 1024

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

function parseReport(r) {
  const legacyDifficulty = Number(r.difficulty) <= 2 ? 0 : Number(r.difficulty) <= 4 ? 1 : Number(r.difficulty) <= 6 ? 2 : Number(r.difficulty) <= 8 ? 3 : 4
  let roadGeometry = null
  try { roadGeometry = r.road_geometry ? JSON.parse(r.road_geometry) : null } catch { /* Ignore malformed legacy data. */ }
  return {
    ...r,
    difficulty: r.difficulty_level ?? legacyDifficulty,
    road_geometry: roadGeometry,
  }
}

async function readBytes(request, maxBytes) {
  const declaredLength = Number(request.headers.get('Content-Length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) throw new RangeError('request too large')
  const reader = request.body?.getReader()
  const chunks = []
  let length = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > maxBytes) {
      await reader.cancel()
      throw new RangeError('request too large')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

async function readSubmission(request) {
  const bytes = await readBytes(request, MAX_SUBMISSION_BYTES)
  if (request.headers.get('Content-Type')?.includes('multipart/form-data')) {
    const formData = await new Response(bytes, { headers: { 'Content-Type': request.headers.get('Content-Type') } }).formData()
    const report = formData.get('report')
    if (typeof report !== 'string') return null
    return { body: JSON.parse(report), hasPhoto: formData.has('photo') }
  }
  return { body: JSON.parse(new TextDecoder().decode(bytes)), hasPhoto: false }
}

async function readJson(request) {
  return JSON.parse(new TextDecoder().decode(await readBytes(request, 16 * 1024)))
}

async function anonymizeIp(request, env, purpose) {
  const ip = request.headers.get('CF-Connecting-IP')
  if (!ip) return null
  const secret = env.IP_HASH_SECRET
  if (!secret) throw new Error('IP hash secret is not configured')
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${purpose}\0${ip}`))
  return `v1:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

function validLocationProof(body, target) {
  const { observed_lat: lat, observed_lng: lng, observed_accuracy: accuracy } = body
  return [lat, lng, accuracy].every((value) => typeof value === 'number' && Number.isFinite(value)) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && accuracy >= 0 && accuracy <= 100 &&
    distanceMeters(target, { lat, lng }) <= 100
}

export async function isAdmin(request, env) {
  const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '')
  if (!token || !env.ADMIN_TOKEN) return false
  const digest = async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  const [actual, expected] = await Promise.all([digest(token), digest(env.ADMIN_TOKEN)])
  return actual.reduce((difference, byte, index) => difference | (byte ^ expected[index]), 0) === 0
}

export async function handleRequest(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS })
    }

    const url = new URL(request.url)
    const path = url.pathname

    if (path.startsWith('/api/admin/') && !await isAdmin(request, env)) {
      return json({ error: '管理者認証に失敗しました' }, 401)
    }

    if (path === '/api/reports' && request.method === 'GET') {
      const names = ['south', 'west', 'north', 'east']
      const bounds = names.map((name) => Number(url.searchParams.get(name)))
      const hasBounds = names.every((name) => url.searchParams.has(name)) && bounds.every(Number.isFinite)
      if (hasBounds && (bounds[0] < -90 || bounds[2] > 90 || bounds[1] < -180 || bounds[3] > 180 || bounds[0] > bounds[2] || bounds[1] > bounds[3])) return json({ error: '地図範囲が正しくありません' }, 400)
      const limit = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '200', 10) || 200))
      let cursor
      try { cursor = url.searchParams.get('cursor') ? JSON.parse(atob(url.searchParams.get('cursor'))) : null } catch { return json({ error: 'ページ指定が正しくありません' }, 400) }
      if (cursor && (!Array.isArray(cursor) || cursor.length !== 2 || cursor.some((value) => typeof value !== 'string'))) return json({ error: 'ページ指定が正しくありません' }, 400)
      let where = "moderation_status = 'published'"
      const values = []
      if (hasBounds) { where += ' AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?'; values.push(bounds[0], bounds[2], bounds[1], bounds[3]) }
      if (cursor) { where += ' AND (created_at < ? OR (created_at = ? AND id < ?))'; values.push(cursor[0], cursor[0], cursor[1]) }
      const { results } = await env.DB.prepare(
        `SELECT id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty,
                difficulty_level, road_geometry, created_at, report_type,
                category, title, description, moderation_status, helpful_count,
                (SELECT COUNT(*) FROM report_confirmations c WHERE c.report_id = reports.id AND c.created_at > datetime('now', '-30 days')) AS confirmation_count
         FROM reports WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
      ).bind(...values, limit + 1).all()
      const page = results.slice(0, limit)
      const last = page.at(-1)
      return json({ reports: page.map(parseReport), next_cursor: results.length > limit ? btoa(JSON.stringify([last.created_at, last.id])) : null })
    }

    if (path === '/api/reports' && request.method === 'POST') {
      let submission
      try {
        submission = await readSubmission(request)
      } catch (error) {
        return json({ error: error instanceof RangeError ? '投稿データが大きすぎます' : '投稿データが正しくありません' }, error instanceof RangeError ? 413 : 400)
      }
      if (!submission?.body || typeof submission.body !== 'object' || Array.isArray(submission.body)) return json({ error: '投稿データが正しくありません' }, 400)
      if (submission.hasPhoto) return json({ error: '写真アップロードは廃止されました' }, 400)
      const { body } = submission
      const { lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, road_geometry, hcaptcha_token, report_type = 'road', category, title, description } = body

      const coordinates = [lat, lng, start_lat, start_lng, end_lat, end_lng]
      if (coordinates.some((value, index) => typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > (index % 2 ? 180 : 90))) {
        return json({ error: '位置情報が正しくありません' }, 400)
      }
      const difficultyLevel = difficulty
      if (!['road', 'information'].includes(report_type) || (report_type === 'road' && (!Number.isInteger(difficultyLevel) || difficultyLevel < 0 || difficultyLevel > 4))) {
        return json({ error: '投稿内容が正しくありません' }, 400)
      }
      const roadPoints = Array.isArray(road_geometry) ? road_geometry : road_geometry?.points
      const invalidRoad = report_type === 'road' && (!Array.isArray(roadPoints) || roadPoints.length < 2 || roadPoints.length > MAX_ROAD_POINTS || roadPoints.some((point) => !Array.isArray(point) || point.length !== 2 || point.some((value) => typeof value !== 'number' || !Number.isFinite(value)) || Math.abs(point[0]) > 90 || Math.abs(point[1]) > 180) || pathDistanceMeters(roadPoints) > MAX_ROAD_METERS)
      if (invalidRoad) return json({ error: '道路は500m以内で指定してください' }, 400)
      if (report_type === 'information' && !['promenade', 'bicycle_parking', 'repair', 'water', 'toilet', 'other'].includes(category)) {
        return json({ error: '便利情報の種類が正しくありません' }, 400)
      }
      if ((title != null && typeof title !== 'string') || (description != null && typeof description !== 'string') || (title?.length || 0) > 80 || (description?.length || 0) > 500) return json({ error: '入力が正しくありません' }, 400)
      if (!validLocationProof(body, { lat, lng })) return json({ error: '現地100m以内で精度100m以下の位置確認が必要です' }, 400)
      if (typeof hcaptcha_token !== 'string' || !hcaptcha_token || hcaptcha_token.length > 8192) return json({ error: 'hCaptcha認証が必要です' }, 400)
      if (!env.HCAPTCHA_SECRET || !env.HCAPTCHA_SITE_KEY || !env.IP_HASH_SECRET) return json({ error: 'サーバーのセキュリティ設定が不足しています' }, 503)

      const clientIp = request.headers.get('CF-Connecting-IP') || ''
      const clientId = await anonymizeIp(request, env, 'reports')
      const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      if (clientId) {
        const recent = await env.DB.prepare('SELECT COUNT(*) AS count FROM reports WHERE ip_address = ? AND created_at > ?').bind(clientId, cutoff).first()
        if (Number(recent?.count) >= 5) return json({ error: '投稿回数が多すぎます。しばらく待ってください' }, 429)
      }

      let verifyRes
      try {
        verifyRes = await fetch('https://api.hcaptcha.com/siteverify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ secret: env.HCAPTCHA_SECRET, response: hcaptcha_token, remoteip: clientIp, sitekey: env.HCAPTCHA_SITE_KEY }),
        })
      } catch (error) {
        console.error('hCaptcha request failed:', error)
        return json({ error: 'hCaptcha認証サービスに接続できません' }, 502)
      }
      if (!verifyRes.ok) return json({ error: 'hCaptcha認証サービスに接続できません' }, 502)
      let verifyData
      try { verifyData = await verifyRes.json() } catch { return json({ error: 'hCaptcha認証サービスの応答が正しくありません' }, 502) }
      if (!verifyData.success) {
        return json({ error: 'hCaptcha認証に失敗しました' }, 400)
      }

      const id = crypto.randomUUID()
      const geomStr = report_type === 'road' ? JSON.stringify({ points: roadPoints.map(([pointLat, pointLng]) => [Number(pointLat), Number(pointLng)]), usage_label: null }) : null
      const insert = env.DB.prepare(`
        INSERT INTO reports (id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, difficulty_level, road_geometry, ip_address, created_at, report_type, category, title, description)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        id, ...coordinates,
        report_type === 'information' ? 1 : difficultyLevel * 2 + 1, report_type === 'information' ? 0 : difficultyLevel, geomStr,
        clientId,
        new Date().toISOString(),
        report_type, category || null, title?.trim() || null, description?.trim() || null,
      )
      const verifierId = await anonymizeIp(request, env, 'confirmations')
      await env.DB.batch([
        insert,
        env.DB.prepare('INSERT INTO report_confirmations (report_id, confirmer_id, created_at) VALUES (?, ?, ?)').bind(id, verifierId, new Date().toISOString()),
        env.DB.prepare('UPDATE reports SET ip_address = NULL WHERE ip_address IS NOT NULL AND created_at <= ?').bind(cutoff),
      ])

      return json({ id }, 201)
    }

    const confirmMatch = path.match(/^\/api\/reports\/([^/]+)\/confirm$/)
    if (confirmMatch && request.method === 'POST') {
      if (!env.IP_HASH_SECRET) return json({ error: 'サーバーのセキュリティ設定が不足しています' }, 503)
      const reportId = decodeURIComponent(confirmMatch[1])
      let body
      try { body = await readJson(request) } catch (error) { return json({ error: '位置情報が正しくありません' }, error instanceof RangeError ? 413 : 400) }
      const report = await env.DB.prepare("SELECT id, lat, lng FROM reports WHERE id = ? AND moderation_status = 'published'").bind(reportId).first()
      if (!report) return json({ error: '投稿が見つかりません' }, 404)
      if (!validLocationProof(body, report)) return json({ error: '現地100m以内で精度100m以下の位置確認が必要です' }, 400)
      const confirmerId = await anonymizeIp(request, env, 'confirmations')
      const recent = await env.DB.prepare("SELECT COUNT(*) AS count FROM report_confirmations WHERE confirmer_id = ? AND created_at > datetime('now', '-10 minutes')").bind(confirmerId).first()
      if (Number(recent?.count) >= 20) return json({ error: '確認回数が多すぎます。しばらく待ってください' }, 429)
      try {
        await env.DB.prepare('INSERT INTO report_confirmations (report_id, confirmer_id, created_at) VALUES (?, ?, ?)').bind(reportId, confirmerId, new Date().toISOString()).run()
      } catch (error) {
        if (error?.message?.includes('UNIQUE constraint failed')) return json({ error: 'この投稿は確認済みです' }, 409)
        throw error
      }
      const total = await env.DB.prepare("SELECT COUNT(*) AS count FROM report_confirmations WHERE report_id = ? AND created_at > datetime('now', '-30 days')").bind(reportId).first()
      return json({ confirmation_count: Number(total?.count || 0), verified: Number(total?.count || 0) >= 3 })
    }

    const flagMatch = path.match(/^\/api\/reports\/([^/]+)\/flags$/)
    if (flagMatch && request.method === 'POST') {
      if (!env.IP_HASH_SECRET) return json({ error: 'サーバーのセキュリティ設定が不足しています' }, 503)
      const reportId = decodeURIComponent(flagMatch[1])
      let body
      try { body = await readJson(request) } catch (error) { return json({ error: '通報データが正しくありません' }, error instanceof RangeError ? 413 : 400) }
      const reason = body?.reason
      if (!['虚偽・古い情報', '誤った場所', '不適切な内容', '個人情報・権利侵害', '重複・スパム'].includes(reason)) return json({ error: '通報理由が正しくありません' }, 400)
      const exists = await env.DB.prepare('SELECT id FROM reports WHERE id = ?').bind(reportId).first()
      if (!exists) return json({ error: '投稿が見つかりません' }, 404)
      const reporterIp = await anonymizeIp(request, env, 'flags') || 'unknown'
      const flagCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const recentFlags = await env.DB.prepare('SELECT COUNT(*) AS count FROM report_flags WHERE reporter_ip = ? AND created_at > ?').bind(reporterIp, flagCutoff).first()
      if (Number(recentFlags?.count) >= 20) return json({ error: '通報回数が多すぎます。しばらく待ってください' }, 429)
      try {
        await env.DB.prepare('INSERT INTO report_flags (id, report_id, reason, reporter_ip, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(crypto.randomUUID(), reportId, reason, reporterIp, 'queued', new Date().toISOString()).run()
      } catch (error) {
        if (error?.message?.includes('UNIQUE constraint failed')) return json({ error: 'この投稿は通報済みです' }, 409)
        console.error('通報の保存に失敗しました:', error)
        return json({ error: '通報の保存に失敗しました' }, 500)
      }
      const total = await env.DB.prepare("SELECT COUNT(*) AS count FROM report_flags WHERE report_id = ? AND status = 'queued'").bind(reportId).first()
      if (Number(total?.count) >= 3) await env.DB.prepare("UPDATE reports SET moderation_status = 'review' WHERE id = ?").bind(reportId).run()
      return json({ ok: true, queued: true }, 201)
    }

    const helpfulMatch = path.match(/^\/api\/reports\/([^/]+)\/helpful$/)
    if (helpfulMatch && request.method === 'POST') {
      if (!env.IP_HASH_SECRET) return json({ error: 'サーバーのセキュリティ設定が不足しています' }, 503)
      const reportId = decodeURIComponent(helpfulMatch[1])
      const report = await env.DB.prepare("SELECT id FROM reports WHERE id = ? AND report_type = 'information' AND moderation_status = 'published'").bind(reportId).first()
      if (!report) return json({ error: '情報が見つかりません' }, 404)
      const voterIp = await anonymizeIp(request, env, 'helpful') || 'unknown'
      const helpfulCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const recentHelpful = await env.DB.prepare('SELECT COUNT(*) AS count FROM helpful_votes WHERE voter_ip = ? AND created_at > ?').bind(voterIp, helpfulCutoff).first()
      if (Number(recentHelpful?.count) >= 60) return json({ error: '評価回数が多すぎます。しばらく待ってください' }, 429)
      await env.DB.prepare('INSERT OR IGNORE INTO helpful_votes (report_id, voter_ip, created_at) VALUES (?, ?, ?)')
        .bind(reportId, voterIp, new Date().toISOString()).run()
      await env.DB.prepare('UPDATE reports SET helpful_count = (SELECT COUNT(*) FROM helpful_votes WHERE report_id = ?) WHERE id = ?')
        .bind(reportId, reportId).run()
      const updated = await env.DB.prepare('SELECT helpful_count FROM reports WHERE id = ?').bind(reportId).first()
      return json({ helpful_count: Number(updated?.helpful_count || 0) })
    }

    if (path === '/api/admin/flags' && request.method === 'GET') {
      const { results } = await env.DB.prepare(`
        SELECT f.id AS flag_id, f.report_id, f.reason, f.created_at AS flagged_at,
               r.report_type, r.category, r.title, r.description,
               r.lat, r.lng, r.created_at, r.moderation_status
        FROM report_flags f JOIN reports r ON r.id = f.report_id
        WHERE f.status = 'queued' ORDER BY f.created_at DESC
      `).all()
      return json(results)
    }

    const moderationMatch = path.match(/^\/api\/admin\/reports\/([^/]+)\/moderate$/)
    if (moderationMatch && request.method === 'POST') {
      const reportId = decodeURIComponent(moderationMatch[1])
      let body
      try { body = await readJson(request) } catch (error) { return json({ error: '管理操作データが正しくありません' }, error instanceof RangeError ? 413 : 400) }
      const action = body?.action
      if (!['keep', 'hide', 'delete'].includes(action)) return json({ error: '管理操作が正しくありません' }, 400)
      const exists = await env.DB.prepare('SELECT id FROM reports WHERE id = ?').bind(reportId).first()
      if (!exists) return json({ error: '投稿が見つかりません' }, 404)
      if (action === 'delete') {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM report_flags WHERE report_id = ?').bind(reportId),
          env.DB.prepare('DELETE FROM helpful_votes WHERE report_id = ?').bind(reportId),
          env.DB.prepare('DELETE FROM report_confirmations WHERE report_id = ?').bind(reportId),
          env.DB.prepare('DELETE FROM reports WHERE id = ?').bind(reportId),
        ])
      } else {
        await env.DB.batch([
          env.DB.prepare('UPDATE reports SET moderation_status = ? WHERE id = ?').bind(action === 'keep' ? 'published' : 'hidden', reportId),
          env.DB.prepare("UPDATE report_flags SET status = ? WHERE report_id = ? AND status = 'queued'").bind(action === 'keep' ? 'dismissed' : 'resolved', reportId),
        ])
      }
      return json({ ok: true })
    }

    return json({ error: 'Not found' }, 404)
}

export async function purgeExpiredReportIdentifiers(env, now = Date.now()) {
  const cutoff = new Date(now - 10 * 60 * 1000).toISOString()
  const confirmationCutoff = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString()
  await env.DB.batch([
    env.DB.prepare('UPDATE reports SET ip_address = NULL WHERE ip_address IS NOT NULL AND created_at <= ?').bind(cutoff),
    env.DB.prepare('DELETE FROM report_confirmations WHERE created_at <= ?').bind(confirmationCutoff),
  ])
}

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env)
    } catch (error) {
      console.error('Unhandled request error:', error)
      return json({ error: 'サーバー内部でエラーが発生しました' }, 500)
    }
  },
  async scheduled(_controller, env, _ctx) {
    await purgeExpiredReportIdentifiers(env)
  },
}
