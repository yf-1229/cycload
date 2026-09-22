import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import worker, { isAdmin, purgeExpiredReportIdentifiers } from './index.js'

class TestD1Statement {
  constructor(database, sql, values = []) { this.database = database; this.sql = sql; this.values = values }
  bind(...values) { return new TestD1Statement(this.database, this.sql, values) }
  async first() { return this.database.prepare(this.sql).get(...this.values) || null }
  async all() { return { results: this.database.prepare(this.sql).all(...this.values) } }
  async run() { return this.database.prepare(this.sql).run(...this.values) }
}

class TestD1 {
  constructor(database) { this.database = database }
  prepare(sql) { return new TestD1Statement(this.database, sql) }
  async batch(statements) {
    this.database.exec('BEGIN')
    try {
      const results = []
      for (const statement of statements) results.push(await statement.run())
      this.database.exec('COMMIT')
      return results
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }
}

function createEnv() {
  const database = new DatabaseSync(':memory:')
  for (const file of readdirSync(new URL('./migrations/', import.meta.url)).sort()) {
    database.exec(readFileSync(new URL(`./migrations/${file}`, import.meta.url), 'utf8'))
  }
  return {
    database,
    DB: new TestD1(database),
    HCAPTCHA_SECRET: 'hcaptcha-secret',
    HCAPTCHA_SITE_KEY: 'site-key',
    IP_HASH_SECRET: 'ip-hash-secret',
    ADMIN_TOKEN: 'admin-secret',
    AUTH_SECRET: 'auth-secret',
    EMAIL_FROM: 'noreply@example.com',
    EMAIL: { async send() { return { messageId: 'test' } } },
    APP_URL: 'https://app.example.com/cycload/',
    GOOGLE_CLIENT_ID: 'google-client-id',
    GOOGLE_CLIENT_SECRET: 'google-client-secret',
  }
}

function fromCountry(request, country = 'JP') {
  Object.defineProperty(request, 'cf', { value: { country }, configurable: true })
  return request
}

function reportRequest(overrides = {}, ip = '203.0.113.1', token = 'test-session') {
  const body = {
    lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76,
    end_lat: 35.6802, end_lng: 139.7602, difficulty: 1,
    road_geometry: [[35.68, 139.76], [35.6802, 139.7602]],
    report_type: 'road', ...overrides,
  }
  const form = new FormData()
  form.set('report', JSON.stringify(body))
  return fromCountry(new Request('https://example.com/api/reports', { method: 'POST', headers: { 'CF-Connecting-IP': ip, Authorization: `Bearer ${token}` }, body: form }))
}

async function authenticate(env, email = 'rider@example.com', token = 'test-session') {
  let user = env.database.prepare('SELECT id FROM users WHERE email = ?').get(email)
  if (!user) {
    user = { id: crypto.randomUUID() }
    env.database.prepare('INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?)').run(user.id, email, 'Rider', new Date().toISOString())
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  const tokenHash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  env.database.prepare('INSERT OR IGNORE INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(tokenHash, user.id, '2099-01-01T00:00:00.000Z', new Date().toISOString())
  return token
}

async function createReport(_t, env, overrides = {}, ip) {
  const token = await authenticate(env)
  const response = await worker.fetch(reportRequest(overrides, ip, token), env)
  assert.equal(response.status, 201)
  return (await response.json()).id
}

test('admin token is required and matched', async () => {
  const request = (token) => new Request('https://example.com', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  assert.equal(await isAdmin(request(), { ADMIN_TOKEN: 'secret' }), false)
  assert.equal(await isAdmin(request('wrong'), { ADMIN_TOKEN: 'secret' }), false)
  assert.equal(await isAdmin(request('secret'), { ADMIN_TOKEN: 'secret' }), true)
})

test('unsafe mutation and legacy upload routes are gone', async () => {
  const env = {}
  assert.equal((await worker.fetch(new Request('https://example.com/api/reports/id', { method: 'PUT' }), env)).status, 404)
  assert.equal((await worker.fetch(new Request('https://example.com/api/photos/upload', { method: 'POST' }), env)).status, 404)
})

test('normal submission is returned by GET', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env, { category: 'bump' })
  const response = await worker.fetch(new Request('https://example.com/api/reports'), env)
  assert.equal(response.status, 200)
  const reports = (await response.json()).reports
  assert.deepEqual(reports.map((item) => item.id), [id])
  assert.equal(reports[0].category, 'bump')
})

test('road anchors are derived from its geometry', async (t) => {
  const env = createEnv()
  const points = [[35.7, 139.8], [35.7002, 139.8002]]
  const id = await createReport(t, env, { lat: 34, lng: 138, start_lat: 34, start_lng: 138, end_lat: 34.1, end_lng: 138.1, road_geometry: points })
  const stored = env.database.prepare('SELECT lat, lng, start_lat, start_lng, end_lat, end_lng FROM reports WHERE id = ?').get(id)
  assert.deepEqual({ ...stored }, { lat: 35.7, lng: 139.8, start_lat: 35.7, start_lng: 139.8, end_lat: 35.7002, end_lng: 139.8002 })
})

test('geometry-anchor migration repairs valid legacy road rows only', () => {
  const env = createEnv()
  const insert = env.database.prepare(`INSERT INTO reports
    (id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, road_geometry, created_at)
    VALUES (?, 0, 0, 0, 0, 0, 0, 5, ?, '2026-01-01T00:00:00.000Z')`)
  insert.run('legacy-array', JSON.stringify([[35.7, 139.8], [35.7002, 139.8002]]))
  insert.run('legacy-object', JSON.stringify({ points: [[35.71, 139.81], [35.7102, 139.8102]] }))
  insert.run('legacy-invalid', '{bad json')
  insert.run('legacy-boolean', JSON.stringify([[true, 139.8], [35.7002, 139.8002]]))
  env.database.exec(readFileSync(new URL('./migrations/00010_reanchor_road_geometry.sql', import.meta.url), 'utf8'))
  const anchors = env.database.prepare('SELECT id, lat, lng, end_lat, end_lng FROM reports ORDER BY id').all().map((row) => ({ ...row }))
  assert.deepEqual(anchors, [
    { id: 'legacy-array', lat: 35.7, lng: 139.8, end_lat: 35.7002, end_lng: 139.8002 },
    { id: 'legacy-boolean', lat: 0, lng: 0, end_lat: 0, end_lng: 0 },
    { id: 'legacy-invalid', lat: 0, lng: 0, end_lat: 0, end_lng: 0 },
    { id: 'legacy-object', lat: 35.71, lng: 139.81, end_lat: 35.7102, end_lng: 139.8102 },
  ])
})

test('Jev analyzes a report after it is saved without receiving location or account data', async () => {
  const env = createEnv()
  let input
  env.AI = {
    async run(model, value) {
      assert.equal(model, 'typesafe/jev')
      input = value
      return {
        model: 'jev-1.13.0',
        answers: {
          hazard_type: { type: 'choice', choice: 'traffic', confidence: .91, probabilities: { traffic: .91, other: .09 } },
          severity: { type: 'score', score: 2.7, confidence: .88, probabilities: { 2: .3, 3: .7 } },
          likely_temporary: { type: 'noul', noul: .08 },
        },
      }
    },
  }
  const tasks = []
  const response = await worker.fetch(reportRequest({ category: 'narrow', description: '大型トラックが多く、路肩がほとんどありません' }, undefined, await authenticate(env)), env, {
    waitUntil(task) { tasks.push(task) },
  })
  assert.equal(response.status, 201)
  assert.equal(tasks.length, 1)
  await Promise.all(tasks)
  assert.deepEqual(input.state.report.category, { code: 'narrow', label: '道が狭い・交通量が多い' })
  assert.deepEqual(Object.keys(input.questions).sort(), ['description_matches_category', 'description_matches_difficulty', 'hazard_type', 'likely_temporary', 'severity', 'suspicious_report', 'useful_for_route_planning'])
  assert.equal('lat' in input.state.report, false)
  assert.equal('road_geometry' in input.state.report, false)
  assert.equal('user_id' in input.state.report, false)
  assert.equal('ip_address' in input.state.report, false)
  const id = (await response.json()).id
  const stored = env.database.prepare('SELECT answers_json, model FROM report_analysis WHERE report_id = ?').get(id)
  assert.equal(stored.model, 'jev-1.13.0')
  assert.equal(JSON.parse(stored.answers_json).hazard_type.choice, 'traffic')
  const reports = (await (await worker.fetch(new Request('https://example.com/api/reports'), env)).json()).reports
  assert.equal('analysis' in reports[0], false)
})

test('a Jev failure does not reject an otherwise valid report', async (t) => {
  const env = createEnv()
  env.AI = { async run() { throw new Error('unavailable') } }
  t.mock.method(console, 'error', () => {})
  const tasks = []
  const response = await worker.fetch(reportRequest({ category: 'bump', description: '深い穴があります' }, undefined, await authenticate(env)), env, {
    waitUntil(task) { tasks.push(task) },
  })
  assert.equal(response.status, 201)
  assert.equal(tasks.length, 1)
  await Promise.all(tasks)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_analysis').get().count, 0)
})

test('Jev skips reports with no free text', async () => {
  const env = createEnv()
  let calls = 0
  env.AI = { async run() { calls++ } }
  const response = await worker.fetch(reportRequest({ category: 'bump' }, undefined, await authenticate(env)), env)
  assert.equal(response.status, 201)
  assert.equal(calls, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_analysis').get().count, 0)
})

test('submissions require an account', async () => {
  const env = createEnv()
  assert.equal((await worker.fetch(reportRequest({}, undefined, ''), env)).status, 401)
})

test('email signup uses hCaptcha and creates a session', async (t) => {
  const env = createEnv()
  let emailMessage
  env.EMAIL.send = async (message) => { emailMessage = message; return { messageId: 'sent' } }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.hcaptcha.com/siteverify')
    assert.equal(new URLSearchParams(options.body).get('sitekey'), 'site-key')
    return Response.json({ success: true })
  })
  const start = await worker.fetch(new Request('https://example.com/api/auth/email/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.5' },
    body: JSON.stringify({ email: 'New@Example.com', purpose: 'signup', hcaptcha_token: 'captcha' }),
  }), env)
  assert.equal(start.status, 202)
  const code = emailMessage.text.match(/\d{6}/)[0]
  const verified = await worker.fetch(new Request('https://example.com/api/auth/email/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'new@example.com', purpose: 'signup', code }),
  }), env)
  assert.equal(verified.status, 200)
  const { token } = await verified.json()
  const me = await worker.fetch(new Request('https://example.com/api/auth/me', { headers: { Authorization: `Bearer ${token}` } }), env)
  assert.equal((await me.json()).user.email, 'new@example.com')
})

test('email login sends a code without hCaptcha', async () => {
  const env = createEnv()
  await authenticate(env)
  delete env.HCAPTCHA_SECRET
  delete env.HCAPTCHA_SITE_KEY
  let sent = false
  env.EMAIL.send = async () => { sent = true; return { messageId: 'sent' } }
  const response = await worker.fetch(new Request('https://example.com/api/auth/email/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.6' },
    body: JSON.stringify({ email: 'rider@example.com', purpose: 'login' }),
  }), env)
  assert.equal(response.status, 202)
  assert.equal(sent, true)
})

test('Google OAuth creates an account and session', async (t) => {
  const env = createEnv()
  const clientState = '12345678-1234-4abc-8def-123456789abc'
  const start = await worker.fetch(new Request(`https://example.com/api/auth/google?client_state=${clientState}`), env)
  const authorization = new URL(start.headers.get('Location'))
  assert.equal(authorization.origin, 'https://accounts.google.com')
  const state = authorization.searchParams.get('state')
  t.mock.method(globalThis, 'fetch', async (url) => url === 'https://oauth2.googleapis.com/token'
    ? Response.json({ access_token: 'google-access-token' })
    : Response.json({ sub: 'google-user-1', email: 'google@example.com', email_verified: true, name: 'Google Rider' }))
  const callback = await worker.fetch(new Request(`https://example.com/api/auth/google/callback?state=${encodeURIComponent(state)}&code=google-code`), env)
  const redirect = new URL(callback.headers.get('Location'))
  const token = new URLSearchParams(redirect.hash.slice(1)).get('session')
  assert.equal(new URLSearchParams(redirect.hash.slice(1)).get('oauth_state'), clientState)
  const me = await worker.fetch(new Request('https://example.com/api/auth/me', { headers: { Authorization: `Bearer ${token}` } }), env)
  assert.equal((await me.json()).user.display_name, 'Google Rider')
})

test('account deletion removes the account and its reports', async (t) => {
  const env = createEnv()
  const reportId = await createReport(t, env)
  env.database.prepare('INSERT INTO report_flags (id, report_id, reason, reporter_ip, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('flag', reportId, '虚偽・古い情報', 'reporter', 'queued', new Date().toISOString())
  const response = await worker.fetch(new Request('https://example.com/api/me', { method: 'DELETE', headers: { Authorization: 'Bearer test-session' } }), env)
  assert.equal(response.status, 200)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM users').get().count, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_confirmations').get().count, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_flags').get().count, 0)
})

test('unknown road reason is rejected', async () => {
  const env = createEnv()
  assert.equal((await worker.fetch(reportRequest({ category: 'surprise' }, undefined, await authenticate(env)), env)).status, 400)
})

test('GET filters by map bounds and paginates with a cursor', async (t) => {
  const env = createEnv()
  const ids = []
  for (let index = 0; index < 3; index++) {
    const lat = 35.68 + index * .001
    ids.push(await createReport(t, env, { road_geometry: [[lat, 139.76], [lat + .0002, 139.7602]] }))
  }
  await createReport(t, env, { road_geometry: [[34, 139], [34.0002, 139.0002]] })
  const first = await (await worker.fetch(new Request('https://example.com/api/reports?south=35&west=139&north=36&east=140&limit=2'), env)).json()
  assert.equal(first.reports.length, 2)
  assert.ok(first.next_cursor)
  const second = await (await worker.fetch(new Request(`https://example.com/api/reports?south=35&west=139&north=36&east=140&limit=2&cursor=${encodeURIComponent(first.next_cursor)}`), env)).json()
  assert.equal(second.reports.length, 1)
  assert.equal(new Set([...first.reports, ...second.reports].map((item) => item.id)).size, 3)
  assert.equal(ids.includes(second.reports[0].id), true)
})

test('GET rejects partial map bounds', async () => {
  const env = createEnv()
  assert.equal((await worker.fetch(new Request('https://example.com/api/reports?south=35'), env)).status, 400)
})

test('sixth submission from one IP within ten minutes is rate limited', async (t) => {
  const env = createEnv()
  await authenticate(env)
  for (let count = 0; count < 5; count++) assert.equal((await worker.fetch(reportRequest(), env)).status, 201)
  assert.equal((await worker.fetch(reportRequest(), env)).status, 429)
})

test('three independent flags move a report to review', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  for (let index = 1; index <= 3; index++) {
    const request = new Request(`https://example.com/api/reports/${id}/flags`, {
      method: 'POST', headers: { 'CF-Connecting-IP': `203.0.113.${index}`, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ reason: '虚偽・古い情報' }),
    })
    assert.equal((await worker.fetch(request, env)).status, 201)
  }
  assert.equal(env.database.prepare('SELECT moderation_status FROM reports WHERE id = ?').get(id).moderation_status, 'review')
})

test('admin can keep, hide, and delete reports', async (t) => {
  const env = createEnv()
  await authenticate(env)
  const ids = []
  for (let index = 0; index < 3; index++) {
    const response = await worker.fetch(reportRequest({}, `203.0.113.${index + 1}`), env)
    ids.push((await response.json()).id)
  }
  env.database.prepare("UPDATE reports SET moderation_status = 'review' WHERE id = ?").run(ids[0])
  for (const [id, action] of ids.map((id, index) => [id, ['keep', 'hide', 'delete'][index]])) {
    const request = new Request(`https://example.com/api/admin/reports/${id}/moderate`, {
      method: 'POST', headers: { Authorization: 'Bearer admin-secret', 'Content-Type': 'text/plain' }, body: JSON.stringify({ action }),
    })
    assert.equal((await worker.fetch(request, env)).status, 200)
  }
  assert.equal(env.database.prepare('SELECT moderation_status FROM reports WHERE id = ?').get(ids[0]).moderation_status, 'published')
  assert.equal(env.database.prepare('SELECT moderation_status FROM reports WHERE id = ?').get(ids[1]).moderation_status, 'hidden')
  assert.equal(env.database.prepare('SELECT id FROM reports WHERE id = ?').get(ids[2]), undefined)
})

test('duplicate helpful votes from one IP count once', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env, { report_type: 'information', category: 'water', difficulty: 0, road_geometry: null })
  const vote = () => worker.fetch(new Request(`https://example.com/api/reports/${id}/helpful`, { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.1' } }), env)
  assert.equal((await (await vote()).json()).helpful_count, 1)
  assert.equal((await (await vote()).json()).helpful_count, 1)
})

test('submissions are limited to Japanese networks', async () => {
  const env = createEnv()
  const overseas = reportRequest()
  Object.defineProperty(overseas, 'cf', { value: { country: 'US' } })
  assert.equal((await worker.fetch(overseas, env)).status, 403)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0)
})

test('two other people in Japan confirm a report', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env, {}, '203.0.113.1')
  const confirm = (ip, country = 'JP') => worker.fetch(fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': ip } }), country), env)
  assert.equal((await (await confirm('203.0.113.2')).json()).confirmation_count, 2)
  const result = await (await confirm('203.0.113.3')).json()
  assert.equal(result.confirmation_count, 3)
  assert.equal(result.verified, true)
  assert.equal((await confirm('203.0.113.3')).status, 409)
  assert.equal((await confirm('203.0.113.4', 'US')).status, 403)
})

test('scheduled cleanup removes expired report identifiers', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  env.database.prepare("UPDATE reports SET created_at = '2026-09-13T00:00:00.000Z' WHERE id = ?").run(id)
  env.database.prepare("UPDATE report_confirmations SET created_at = '2026-08-13T00:00:00.000Z' WHERE report_id = ?").run(id)
  await purgeExpiredReportIdentifiers(env, Date.parse('2026-09-13T00:10:00.000Z'))
  assert.equal(env.database.prepare('SELECT ip_address FROM reports WHERE id = ?').get(id).ip_address, null)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_confirmations WHERE report_id = ?').get(id).count, 0)
})

test('road geometry point limit is enforced without calling external services', async () => {
  const env = createEnv()
  await authenticate(env)
  const points = Array.from({ length: 501 }, () => [35.68, 139.76])
  const request = fromCountry(new Request('https://example.com/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Authorization: 'Bearer test-session' },
    body: JSON.stringify({ lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76, end_lat: 35.68, end_lng: 139.76, difficulty: 1, road_geometry: points }),
  }))
  assert.equal((await worker.fetch(request, env)).status, 400)
})
