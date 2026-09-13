import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import worker, { inspectPhoto, isAdmin, purgeExpiredReportIdentifiers } from './index.js'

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
  const objects = new Map()
  return {
    database,
    DB: new TestD1(database),
    PHOTOS: {
      async put(key, body, options) { objects.set(key, { body, httpMetadata: options?.httpMetadata }) },
      async get(key) { return objects.get(key) || null },
      async delete(key) { objects.delete(key) },
    },
    HCAPTCHA_SECRET: 'hcaptcha-secret',
    HCAPTCHA_SITE_KEY: 'site-key',
    IP_HASH_SECRET: 'ip-hash-secret',
    ADMIN_TOKEN: 'admin-secret',
  }
}

function reportRequest(overrides = {}, ip = '203.0.113.1') {
  const body = {
    lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76,
    end_lat: 35.6802, end_lng: 139.7602, difficulty: 1,
    road_geometry: [[35.68, 139.76], [35.6802, 139.7602]],
    hcaptcha_token: 'valid-token', report_type: 'road', ...overrides,
  }
  const form = new FormData()
  const photo = body.photo
  delete body.photo
  form.set('report', JSON.stringify(body))
  if (photo) form.set('photo', photo)
  return new Request('https://example.com/api/reports', { method: 'POST', headers: { 'CF-Connecting-IP': ip }, body: form })
}

function mockCaptcha(t) {
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const params = new URLSearchParams(options.body)
    assert.equal(params.get('sitekey'), 'site-key')
    return Response.json({ success: true })
  })
}

async function createReport(t, env, overrides = {}, ip) {
  mockCaptcha(t)
  const response = await worker.fetch(reportRequest(overrides, ip), env)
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

test('photo validation checks magic bytes and size', async () => {
  assert.equal((await inspectPhoto(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'x.png', { type: 'image/png' }))).contentType, 'image/png')
  assert.ok((await inspectPhoto(new File(['not an image'], 'x.png', { type: 'image/png' }))).error)
  assert.ok((await inspectPhoto(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'x.jpg', { type: 'image/jpeg' }))).error)
  assert.ok((await inspectPhoto(new File([new Uint8Array([0xff, 0xd8, 0xff]), 'Exif\0\0'], 'exif.jpg', { type: 'image/jpeg' }))).error)
})

test('normal submission is returned by GET', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  const response = await worker.fetch(new Request('https://example.com/api/reports'), env)
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).map((item) => item.id), [id])
})

test('sixth submission from one IP within ten minutes is rate limited', async (t) => {
  const env = createEnv()
  mockCaptcha(t)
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
  mockCaptcha(t)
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

test('R2 upload failure returns 500 without inserting a report', async (t) => {
  const env = createEnv()
  mockCaptcha(t)
  env.PHOTOS.put = async () => { throw new Error('R2 unavailable') }
  const photo = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'photo.jpg', { type: 'image/jpeg' })
  assert.equal((await worker.fetch(reportRequest({ photo }), env)).status, 500)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0)
})

test('scheduled cleanup removes expired report identifiers', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  env.database.prepare("UPDATE reports SET created_at = '2026-09-13T00:00:00.000Z' WHERE id = ?").run(id)
  await purgeExpiredReportIdentifiers(env, Date.parse('2026-09-13T00:10:00.000Z'))
  assert.equal(env.database.prepare('SELECT ip_address FROM reports WHERE id = ?').get(id).ip_address, null)
})

test('road geometry point limit is enforced before captcha or database access', async () => {
  const points = Array.from({ length: 501 }, () => [35.68, 139.76])
  const request = new Request('https://example.com/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76, end_lat: 35.68, end_lng: 139.76, difficulty: 1, road_geometry: points, hcaptcha_token: 'unused' }),
  })
  let touched = false
  const env = { DB: { prepare() { touched = true; return {} } } }
  assert.equal((await worker.fetch(request, env)).status, 400)
  assert.equal(touched, false)
})
