const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

function parseReport(r) {
  return {
    ...r,
    road_geometry: r.road_geometry ? JSON.parse(r.road_geometry) : null,
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS })
    }

    const url = new URL(request.url)
    const path = url.pathname

    if (path === '/api/reports' && request.method === 'GET') {
      const { results } = await env.DB.prepare(
        "SELECT * FROM reports WHERE moderation_status IN ('published', 'review') ORDER BY created_at DESC",
      ).all()
      return json(results.map(parseReport))
    }

    if (path === '/api/reports' && request.method === 'POST') {
      const body = JSON.parse(await request.text())
      const { lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, photo_url, road_geometry, hcaptcha_token, report_type = 'road', category, title, description } = body

      const coordinates = [lat, lng, start_lat, start_lng, end_lat, end_lng].map(Number)
      if (coordinates.some((value, index) => !Number.isFinite(value) || Math.abs(value) > (index % 2 ? 180 : 90))) {
        return json({ error: '位置情報が正しくありません' }, 400)
      }
      if (!['road', 'information'].includes(report_type) || (report_type === 'road' && (!Number.isInteger(Number(difficulty)) || difficulty < 1 || difficulty > 10))) {
        return json({ error: '投稿内容が正しくありません' }, 400)
      }
      if (report_type === 'information' && !['promenade', 'bicycle_parking', 'repair', 'water', 'toilet', 'other'].includes(category)) {
        return json({ error: '便利情報の種類が正しくありません' }, 400)
      }
      if ((title?.length || 0) > 80 || (description?.length || 0) > 500) return json({ error: '入力が長すぎます' }, 400)

      const clientIp = request.headers.get('CF-Connecting-IP') || ''
      const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const recent = await env.DB.prepare('SELECT COUNT(*) AS count FROM reports WHERE ip_address = ? AND created_at > ?').bind(clientIp, cutoff).first()
      if (clientIp && Number(recent?.count) >= 5) return json({ error: '投稿回数が多すぎます。しばらく待ってください' }, 429)

      const verifyRes = await fetch('https://hcaptcha.com/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret: env.HCAPTCHA_SECRET,
          response: hcaptcha_token,
          remoteip: clientIp,
        }),
      })
      const verifyData = await verifyRes.json()
      if (!verifyData.success) {
        return json({ error: 'hCaptcha認証に失敗しました' }, 400)
      }

      const id = crypto.randomUUID()
      const geomStr = road_geometry ? JSON.stringify(road_geometry) : null
      await env.DB.prepare(`
        INSERT INTO reports (id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, photo_url, road_geometry, ip_address, created_at, report_type, category, title, description)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        id, lat, lng, start_lat, start_lng, end_lat, end_lng,
        report_type === 'information' ? 1 : difficulty, photo_url || null, geomStr,
        clientIp || null,
        new Date().toISOString(),
        report_type, category || null, title?.trim() || null, description?.trim() || null,
      ).run()

      return json({ id }, 201)
    }

    const flagMatch = path.match(/^\/api\/reports\/([^/]+)\/flags$/)
    if (flagMatch && request.method === 'POST') {
      const reportId = decodeURIComponent(flagMatch[1])
      const { reason } = JSON.parse(await request.text())
      if (!['誤った場所', '不適切な内容', '重複・スパム'].includes(reason)) return json({ error: '通報理由が正しくありません' }, 400)
      const exists = await env.DB.prepare('SELECT id FROM reports WHERE id = ?').bind(reportId).first()
      if (!exists) return json({ error: '投稿が見つかりません' }, 404)
      const reporterIp = request.headers.get('CF-Connecting-IP') || 'unknown'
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

    const putMatch = path.match(/^\/api\/reports\/([^/]+)$/)
    if (putMatch && request.method === 'PUT') {
      const id = putMatch[1]
      const body = JSON.parse(await request.text())
      const geomStr = body.road_geometry ? JSON.stringify(body.road_geometry) : null
      await env.DB.prepare('UPDATE reports SET road_geometry = ? WHERE id = ?')
        .bind(geomStr, id).run()
      return json({ ok: true })
    }

    if (path === '/api/photos/upload' && request.method === 'POST') {
      const formData = await request.formData()
      const file = formData.get('file')
      if (!file) {
        return json({ error: 'ファイルが指定されていません' }, 400)
      }
      const key = `${Date.now()}-${file.name}`
      await env.PHOTOS.put(key, file.stream(), {
        httpMetadata: { contentType: file.type },
      })
      const photoUrl = `${url.origin}/photos/${key}`
      return json({ url: photoUrl })
    }

    const photoMatch = path.match(/^\/photos\/(.+)$/)
    if (photoMatch && request.method === 'GET') {
      const key = photoMatch[1]
      const object = await env.PHOTOS.get(key)
      if (!object) {
        return new Response('Not found', { status: 404 })
      }
      return new Response(object.body, {
        headers: {
          'Content-Type': object.httpMetadata?.contentType || 'image/jpeg',
          'Cache-Control': 'public, max-age=31536000',
          ...CORS,
        },
      })
    }

    return json({ error: 'Not found' }, 404)
  },
}
