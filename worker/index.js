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
        'SELECT * FROM reports ORDER BY created_at DESC',
      ).all()
      return json(results.map(parseReport))
    }

    if (path === '/api/reports' && request.method === 'POST') {
      const body = JSON.parse(await request.text())
      const { lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, photo_url, road_geometry, hcaptcha_token, ip_address } = body

      const verifyRes = await fetch('https://hcaptcha.com/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret: env.HCAPTCHA_SECRET,
          response: hcaptcha_token,
          remoteip: request.headers.get('CF-Connecting-IP') || ip_address || '',
        }),
      })
      const verifyData = await verifyRes.json()
      if (!verifyData.success) {
        return json({ error: 'hCaptcha認証に失敗しました' }, 400)
      }

      const id = crypto.randomUUID()
      const geomStr = road_geometry ? JSON.stringify(road_geometry) : null
      await env.DB.prepare(`
        INSERT INTO reports (id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, photo_url, road_geometry, ip_address, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        id, lat, lng, start_lat, start_lng, end_lat, end_lng,
        difficulty, photo_url || null, geomStr,
        request.headers.get('CF-Connecting-IP') || ip_address || null,
        new Date().toISOString(),
      ).run()

      return json({ id }, 201)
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
