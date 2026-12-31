import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import worker from './index.ts'
import {
  ADMIN_OTP_COOKIE,
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
  createAdminSession,
  createOtpChallenge,
  otpCodeHash,
  signValue,
} from './adminAuth.ts'

// Adversarial tests: every test here attacks the Worker the way a hostile
// client would — forged sessions, type-confused payloads, injection-shaped
// strings, spoofed platform headers, oversized bodies, and method confusion.
// They complement index.test.ts / reactions.test.ts (which pin the happy-path
// contracts) by pinning the failure modes. The mock-D1 harness is the same
// structural double those files use.

type TestRow = Record<string, unknown>

interface TestStatement {
  get(...params: unknown[]): TestRow
  all(...params: unknown[]): TestRow[]
  run(...params: unknown[]): { changes: number }
}

interface TestDatabase {
  prepare(sql: string): TestStatement
  exec(sql: string): void
}

interface TestD1Result {
  success: boolean
  meta: { changes: number }
}

class TestD1Statement {
  database: TestDatabase
  sql: string
  values: unknown[]
  constructor(database: TestDatabase, sql: string, values: unknown[] = []) { this.database = database; this.sql = sql; this.values = values }
  bind(...values: unknown[]): TestD1Statement { return new TestD1Statement(this.database, this.sql, values) }
  async first(): Promise<TestRow | null> { return this.database.prepare(this.sql).get(...this.values) || null }
  async all(): Promise<{ results: TestRow[] }> { return { results: this.database.prepare(this.sql).all(...this.values) } }
  async run(): Promise<TestD1Result> { const result = this.database.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: result.changes } } }
}

interface TestD1Like {
  prepare(sql: string): TestD1Statement
  batch(statements: TestD1Statement[]): Promise<TestD1Result[]>
}

class TestD1 implements TestD1Like {
  database: TestDatabase
  constructor(database: TestDatabase) { this.database = database }
  prepare(sql: string): TestD1Statement { return new TestD1Statement(this.database, sql) }
  async batch(statements: TestD1Statement[]): Promise<TestD1Result[]> {
    this.database.exec('BEGIN')
    try {
      const results: TestD1Result[] = []
      for (const statement of statements) results.push(await statement.run())
      this.database.exec('COMMIT')
      return results
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }
}

interface TestEnv {
  database: TestDatabase
  DB: TestD1Like
  HCAPTCHA_SECRET?: string
  HCAPTCHA_SITE_KEY?: string
  IP_HASH_SECRET?: string
  ADMIN_EMAIL: string
  ADMIN_SESSION_SECRET?: string
  RESEND_API_KEY?: string
  MAIL_FROM?: string
  ALLOWED_ORIGINS?: string
  NAV_ROUTER_URL?: string
  ASSETS: { fetch(request: Request): Promise<Response> }
}

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> }

const fetchWorker = worker.fetch as unknown as <E>(request: Request, env: E) => Promise<TestResponse>

test.beforeEach((t) => {
  // Only hCaptcha siteverify is expected on these routes by default; tests that
  // exercise proxies re-mock fetch for their own length, like index.test.ts does.
  const { mock } = t as TestContext
  mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    assert.equal(url, 'https://api.hcaptcha.com/siteverify')
    const form = new URLSearchParams(options.body as string | URLSearchParams)
    assert.equal(form.get('secret'), 'hcaptcha-secret')
    assert.equal(form.get('sitekey'), 'site-key')
    return Response.json({ success: form.get('response') === 'valid-captcha' })
  })
})

function createEnv(overrides: Partial<TestEnv> = {}): TestEnv {
  const database = new DatabaseSync(':memory:') as unknown as TestDatabase
  for (const file of readdirSync(new URL('./migrations/', import.meta.url)).sort()) {
    database.exec(readFileSync(new URL(`./migrations/${file}`, import.meta.url), 'utf8'))
  }
  return {
    database,
    DB: new TestD1(database),
    HCAPTCHA_SECRET: 'hcaptcha-secret',
    HCAPTCHA_SITE_KEY: 'site-key',
    IP_HASH_SECRET: 'ip-hash-secret',
    ADMIN_EMAIL: 'operator@example.com',
    ADMIN_SESSION_SECRET: 'session-secret',
    RESEND_API_KEY: 'resend-key',
    MAIL_FROM: 'no-reply@cycload.branchead.com',
    ASSETS: { fetch: async () => new Response('<!doctype html><title>admin</title>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }) },
    ...overrides,
  }
}

function fromCountry(request: Request, country = 'JP'): Request {
  Object.defineProperty(request, 'cf', { value: { country }, configurable: true })
  return request
}

const ALLOWED_ORIGIN = 'https://cycload.branchead.com'
const BASE = 'https://cycload.branchead.com'

async function adminHeaders(env: TestEnv, email: string = env.ADMIN_EMAIL): Promise<Record<string, string>> {
  const session = await createAdminSession(env, { email })
  assert.ok(session)
  return { Cookie: `${ADMIN_SESSION_COOKIE}=${session}` }
}

function reportJson(overrides: Record<string, unknown> = {}, ip = '203.0.113.1'): Request {
  const body = {
    lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76,
    end_lat: 35.6802, end_lng: 139.7602, difficulty: 1,
    road_geometry: [[35.68, 139.76], [35.6802, 139.7602]],
    report_type: 'road', hcaptcha_token: 'valid-captcha', ...overrides,
  }
  return fromCountry(new Request(`${BASE}/api/reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, Origin: ALLOWED_ORIGIN },
    body: JSON.stringify(body),
  }))
}

async function createReport(env: TestEnv, overrides: Record<string, unknown> = {}, ip?: string): Promise<string> {
  const response = await fetchWorker(reportJson(overrides, ip), env)
  assert.equal(response.status, 201)
  return (await response.json()).id
}

// The Worker posts the mailed code to Resend; read it back out of the request body.
function mockMailer(t: TestContext): { code: string }[] {
  const sent: { code: string }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    assert.equal(String(url), 'https://api.resend.com/emails')
    const body = JSON.parse(options.body as string)
    sent.push({ code: String(body.text).match(/\b(\d{6})\b/)?.[1] as string })
    return { ok: true, status: 200, json: async () => ({}) }
  })
  return sent
}

async function requestCode(env: TestEnv, ip = '203.0.113.30'): Promise<Response> {
  return fetchWorker(new Request(`${BASE}/api/admin/auth/otp`, {
    method: 'POST', headers: { 'CF-Connecting-IP': ip, Origin: ALLOWED_ORIGIN },
  }), env)
}

function verifyRequest(challengeCookie: string | null, code: string): Request {
  return new Request(`${BASE}/api/admin/auth/verify`, {
    method: 'POST',
    headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded', Cookie: challengeCookie!.split(';')[0] },
    body: `code=${encodeURIComponent(code)}`,
  })
}

function otpCookieOf(response: Response): string {
  const setCookie = response.headers.get('Set-Cookie')
  const match = new RegExp(`${ADMIN_OTP_COOKIE}=([^;]*)`).exec(setCookie || '')
  assert.ok(match, 'expected an OTP challenge cookie')
  return `${ADMIN_OTP_COOKIE}=${match[1]}`
}

function setCookiesOf(response: Response): string[] {
  // node's Headers merges repeated Set-Cookie with ", "; split on cookie names.
  return (response.headers.get('Set-Cookie') || '').split(/, (?=(?:cycload_admin_))/)
}

function count(table: string, env: TestEnv): number {
  return Number(env.database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count)
}

// --- Authorization / IDOR ---------------------------------------------------

test('adversarial authz: /api/admin/* rejects anonymous, garbage, tampered, wrong-version, wrong-identity, and expired sessions', async () => {
  const env = createEnv()
  const id = await createReport(env)
  const flagsUrl = `${BASE}/api/admin/flags`
  const moderateUrl = `${BASE}/api/admin/reports/${id}/moderate`

  const cases: [string, Record<string, string>][] = [
    ['no cookie', {}],
    ['garbage cookie', { Cookie: `${ADMIN_SESSION_COOKIE}=not-a-signed-value` }],
    ['empty cookie', { Cookie: `${ADMIN_SESSION_COOKIE}=` }],
  ]
  // A valid signature with the wrong payload version.
  const wrongVersion = await signValue(env, { v: 2, email: env.ADMIN_EMAIL, sub: null, exp: Math.floor(Date.now() / 1000) + 3600 })
  cases.push(['wrong version', { Cookie: `${ADMIN_SESSION_COOKIE}=${wrongVersion}` }])
  // A valid signature for an address that is not ADMIN_EMAIL.
  const wrongEmail = await signValue(env, { v: 1, email: 'attacker@evil.example', sub: null, exp: Math.floor(Date.now() / 1000) + 3600 })
  cases.push(['non-admin identity', { Cookie: `${ADMIN_SESSION_COOKIE}=${wrongEmail}` }])
  // A valid session whose expiry is already past.
  const expired = await createAdminSession(env, { email: env.ADMIN_EMAIL }, Date.now() - 9 * 60 * 60 * 1000)
  cases.push(['expired session', { Cookie: `${ADMIN_SESSION_COOKIE}=${expired}` }])
  // A valid session with the first signature character flipped (the last
  // base64url character carries padding bits, so it is not a reliable flip).
  const valid = (await createAdminSession(env, { email: env.ADMIN_EMAIL }))!
  const dot = valid.lastIndexOf('.')
  const tampered = `${valid.slice(0, dot + 1)}${valid[dot + 1] === 'A' ? 'B' : 'A'}${valid.slice(dot + 2)}`
  cases.push(['tampered signature', { Cookie: `${ADMIN_SESSION_COOKIE}=${tampered}` }])

  for (const [label, headers] of cases) {
    const flags = await fetchWorker(new Request(flagsUrl, { headers }), env)
    assert.equal(flags.status, 401, `flags must reject ${label}`)
    const moderate = await fetchWorker(new Request(moderateUrl, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN }, body: JSON.stringify({ action: 'delete' }) }), env)
    assert.equal(moderate.status, 401, `moderate must reject ${label}`)
    const page = await fetchWorker(new Request(`${BASE}/admin/`, { headers }), env)
    assert.equal(page.status, 403, `/admin must reject ${label}`)
    const session = await fetchWorker(new Request(`${BASE}/api/admin/session`, { headers }), env)
    assert.equal(session.status, 401, `session probe must reject ${label}`)
  }
  // None of the attacks deleted the report.
  assert.equal(count('reports', env), 1)
  // The real session still works.
  const ok = await fetchWorker(new Request(flagsUrl, { headers: await adminHeaders(env) }), env)
  assert.equal(ok.status, 200)
})

test('adversarial authz: moderation validates action and target; confirm/helpful/flag validate the report', async () => {
  const env = createEnv()
  const headers = await adminHeaders(env)
  const post = (url: string, body: unknown, extra: Record<string, string> = {}) => fetchWorker(new Request(url, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, ...extra }, body: JSON.stringify(body),
  }), env)

  // Unknown report id and unknown action are both rejected; malformed percent too.
  assert.equal((await post(`${BASE}/api/admin/reports/${crypto.randomUUID()}/moderate`, { action: 'delete' })).status, 404)
  const id = await createReport(env)
  assert.equal((await post(`${BASE}/api/admin/reports/${id}/moderate`, { action: 'nuke' })).status, 400)
  assert.equal((await post(`${BASE}/api/admin/reports/${id}/moderate`, { action: ['delete'] })).status, 400)
  assert.equal((await post(`${BASE}/api/admin/reports/%zz/moderate`, { action: 'delete' })).status, 404)
  assert.equal((await post(`${BASE}/api/admin/reports/%2e%2e%2fadmin/moderate`, { action: 'delete' })).status, 404)

  // confirm requires a published report; helpful requires a published information report.
  await post(`${BASE}/api/admin/reports/${id}/moderate`, { action: 'hide' })
  const confirmHidden = await fetchWorker(fromCountry(new Request(`${BASE}/api/reports/${id}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.2' } })), env)
  assert.equal(confirmHidden.status, 404)
  const helpfulRoad = await fetchWorker(new Request(`${BASE}/api/reports/${id}/helpful`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.2', Origin: ALLOWED_ORIGIN } }), env)
  assert.equal(helpfulRoad.status, 404)
  const flagMissing = await fetchWorker(new Request(`${BASE}/api/reports/${crypto.randomUUID()}/flags`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.2', 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN }, body: JSON.stringify({ reason: '重複・スパム' }) }), env)
  assert.equal(flagMissing.status, 404)
  const flagBadReason = await fetchWorker(new Request(`${BASE}/api/reports/${id}/flags`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.2', 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN }, body: JSON.stringify({ reason: 'x\'; DROP TABLE report_flags;--' }) }), env)
  assert.equal(flagBadReason.status, 400)
  assert.equal(count('report_flags', env), 0)
})

// --- Input validation / injection ----------------------------------------------

test('adversarial input: type-confused and out-of-range report fields are all rejected without a write', async () => {
  const env = createEnv()
  const bad: Record<string, unknown>[] = [
    { lat: '35.68' }, { lat: [35.68] }, { lat: { value: 35.68 } }, { lat: null }, { lat: 1e999 },
    { lng: '139.76' }, { end_lng: 1e999 },
    { difficulty: '2' }, { difficulty: 1.5 }, { difficulty: -1 }, { difficulty: 5 }, { difficulty: null },
    { report_type: 'ROAD' }, { report_type: 'road ' }, { report_type: ['road'] },
    { category: '__proto__' }, { category: 'constructor' }, { category: 'hasOwnProperty' }, { category: 1 },
    { title: 123 }, { title: ['x'] }, { title: { x: 1 } }, { title: 'x'.repeat(81) },
    { description: 5 }, { description: 'x'.repeat(501) },
    { road_geometry: 'not-an-array' }, { road_geometry: [[35.68]] }, { road_geometry: [[35.68, 139.76], ['35.68', '139.76']] },
    { road_geometry: [[91, 139.76], [91.001, 139.761]] }, { road_geometry: [[35.68, 181], [35.681, 181.001]] },
    { hcaptcha_token: { token: 'valid-captcha' } },
  ]
  for (const overrides of bad) {
    const response = await fetchWorker(reportJson(overrides, `203.0.113.${Math.floor(Math.random() * 200) + 20}`), env)
    assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(overrides).slice(0, 80)}`)
  }
  assert.equal(count('reports', env), 0)
  // Boundary values that must be accepted: 80-char title, 500-char description.
  const ok = await fetchWorker(reportJson({ title: 'x'.repeat(80), description: 'y'.repeat(500) }, '203.0.113.90'), env)
  assert.equal(ok.status, 201)
})

test('adversarial input: control characters and script-looking text are stored as inert data', async () => {
  const env = createEnv()
  const hostile = '"><script>alert(1)</script>\u0000\u001f'
  const id = await createReport(env, { title: hostile, description: hostile })
  const response = await fetchWorker(new Request(`${BASE}/api/reports?south=35.67&west=139.75&north=35.69&east=139.78`), env)
  const found = (await response.json()).reports.find((report: { id: string }) => report.id === id)
  // The API returns the raw string as JSON data; escaping is the renderer's job.
  assert.equal(found.title, hostile)
  assert.equal(found.description, hostile)
})

test('adversarial injection: SQL-shaped payloads in text, cursor, bounds, and limit are inert', async () => {
  const env = createEnv()
  const title = `x'); DROP TABLE reports;--`
  const id = await createReport(env, { title })
  // The table survived and the string round-trips as data.
  assert.equal(count('reports', env), 1)
  const listed = await (await fetchWorker(new Request(`${BASE}/api/reports`), env)).json()
  assert.equal(listed.reports.find((report: { id: string }) => report.id === id).title, title)

  const all = 'south=-90&west=-180&north=90&east=180'
  // A cursor carrying SQL metacharacters is a bound parameter: empty page, not the whole table.
  const injectedCursor = btoa(JSON.stringify([`2020-01-01' OR '1'='1`, 'x']))
  const page = await (await fetchWorker(new Request(`${BASE}/api/reports?${all}&cursor=${encodeURIComponent(injectedCursor)}`), env)).json()
  assert.equal(page.reports.length, 0)
  // Malformed cursors are 400, never 500.
  // A cursor that decodes to JSON null is treated as "no cursor" (first page),
  // which is benign; anything else malformed is a 400.
  for (const cursor of ['%%%not-base64%%%', btoa('[1, 2]'), btoa('["only-one"]'), btoa('"a-string"')]) {
    const response = await fetchWorker(new Request(`${BASE}/api/reports?cursor=${encodeURIComponent(cursor)}`), env)
    assert.equal(response.status, 400, `cursor ${cursor.slice(0, 24)} must be 400`)
  }
  // Inverted or non-numeric bounds are 400; non-numeric limit falls back to the default cap.
  assert.equal((await fetchWorker(new Request(`${BASE}/api/reports?south=35.7&west=139.76&north=35.6&east=139.78`), env)).status, 400)
  assert.equal((await fetchWorker(new Request(`${BASE}/api/reports?south=35%20OR%201=1&west=139.76&north=35.7&east=139.78`), env)).status, 400)
  assert.equal((await fetchWorker(new Request(`${BASE}/api/reports?south=35.6&west=139.76&north=35.7&east=139.78&limit=abc`), env)).status, 200)
  assert.equal((await fetchWorker(new Request(`${BASE}/api/reports?south=35.6&west=139.76&north=35.7&east=139.78&limit=-5`), env)).status, 200)
})

test('adversarial ssrf: route, geocode, and bike-infra parameters cannot escape their fixed upstream URLs', async (t) => {
  const env = createEnv()
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    calls.push(String(url))
    if (String(url).startsWith('https://nominatim.openstreetmap.org/')) return Response.json([])
    return Response.json({ code: 'Ok', routes: [], waypoints: [] })
  })

  const badCoordinates = [
    '139.76,35.68;139.765,35.685/../../admin',
    '139.76,35.68;139.765,35.685?overview=skim',
    '139.76,35.68;#fragment',
    '139.76,35.68',
    '',
    Array.from({ length: 501 }, (_, index) => `${139 + index * 0.0001},${35 + index * 0.0001}`).join(';'),
    `x,${'9'.repeat(20000)}`,
  ]
  for (const coordinates of badCoordinates) {
    const response = await fetchWorker(new Request(`${BASE}/api/route?coordinates=${encodeURIComponent(coordinates)}`, { headers: { 'CF-Connecting-IP': '203.0.113.20', Origin: ALLOWED_ORIGIN } }), env)
    assert.equal(response.status, 400, `coordinates must be rejected: ${coordinates.slice(0, 40)}`)
  }
  // Whitespace-padded but valid input is normalized: the upstream URL carries only numbers.
  const ok = await fetchWorker(new Request(`${BASE}/api/route?coordinates=${encodeURIComponent(' 139.76 , 35.68 ; 139.765,35.685 ')}`, { headers: { 'CF-Connecting-IP': '203.0.113.20', Origin: ALLOWED_ORIGIN } }), env)
  assert.equal(ok.status, 200)
  assert.match(calls.at(-1)!, /^https:\/\/routing\.openstreetmap\.de\/routed-bike\/route\/v1\/driving\/139\.76,35\.68;139\.765,35\.685\?/)

  // The geocode query stays inside the q parameter; upstream-chosen params are not client-settable.
  const payload = 'tokyo&limit=999&format=xml #/etc/passwd'
  const geo = await fetchWorker(new Request(`${BASE}/api/geocode?q=${encodeURIComponent(payload)}`, { headers: { 'CF-Connecting-IP': '203.0.113.21', Origin: ALLOWED_ORIGIN } }), env)
  assert.equal(geo.status, 200)
  const geoUrl = new URL(calls.at(-1)!)
  assert.equal(geoUrl.origin + geoUrl.pathname, 'https://nominatim.openstreetmap.org/search')
  assert.equal(geoUrl.searchParams.get('q'), payload)
  assert.equal(geoUrl.searchParams.get('limit'), '5')
  assert.equal(geoUrl.searchParams.get('format'), 'jsonv2')
  assert.equal((await fetchWorker(new Request(`${BASE}/api/geocode?q=a`, { headers: { 'CF-Connecting-IP': '203.0.113.21', Origin: ALLOWED_ORIGIN } }), env)).status, 400)
  assert.equal((await fetchWorker(new Request(`${BASE}/api/geocode?q=${'x'.repeat(81)}`, { headers: { 'CF-Connecting-IP': '203.0.113.21', Origin: ALLOWED_ORIGIN } }), env)).status, 400)

  // Non-numeric bike-infra bounds never reach Overpass.
  const before = calls.length
  const infra = await fetchWorker(new Request(`${BASE}/api/bike-infra?south=35;DROP&west=139&north=36&east=140`, { headers: { 'CF-Connecting-IP': '203.0.113.22', Origin: ALLOWED_ORIGIN } }), env)
  assert.equal(infra.status, 400)
  assert.equal(calls.length, before, 'no upstream call for invalid bounds')
})

test('adversarial nav: body shape attacks are rejected before any upstream call or quota row', async (t) => {
  const env = createEnv({ NAV_ROUTER_URL: 'https://graphhopper.internal.example/' })
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    calls.push(String(url))
    return Response.json({ paths: [{ distance: 3000, time: 720000, points: { type: 'LineString', coordinates: [[139.76, 35.68], [139.77, 35.69]] }, instructions: [] }] })
  })
  const nav = (body: unknown) => fromCountry(new Request(`${BASE}/api/nav/route`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.60', Origin: ALLOWED_ORIGIN },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
  const badBodies: unknown[] = [
    null, 42, 'a string', [], [ [35.68, 139.76], [35.69, 139.77] ],
    { from: [35.68, 139.76, 0], to: [35.69, 139.77] },
    { from: [35.68, '139.76'], to: [35.69, 139.77] },
    { from: [35.68, 139.76], to: [35.69, 139.77], vias: Array.from({ length: 49 }, (_, index) => [35.68 + index * 0.001, 139.76]) },
    { from: [35.68, 139.76], to: [35.69, 139.77], personal_avoid: [{ mode: 'avoid', points: 'nope' }] },
    { from: [35.68, 139.76], to: [35.69, 139.77], profile: 'car' },
    '{"from":',
  ]
  for (const body of badBodies) {
    const response = await fetchWorker(nav(body), env)
    assert.equal(response.status, 400, `nav body must be rejected: ${JSON.stringify(body)?.slice(0, 60)}`)
  }
  assert.equal(calls.length, 0)
  assert.equal(count('route_requests', env), 0)
})

test('adversarial reactions: segment keys, emoji, and geometry shapes are strictly validated', async () => {
  const env = createEnv()
  const ip = '203.0.113.1'
  const badKeys = ['r1:ABCDEF0123456789', 'r1:zz', 'r1:0123456789abcdef;DROP TABLE road_reactions', '../admin', 'r2:0123456789abcdef', 'r1:0123456789abcdef%00']
  for (const key of badKeys) {
    const response = await fetchWorker(fromCountry(new Request(`${BASE}/api/reactions/${encodeURIComponent(key)}`, {
      method: 'DELETE', headers: { 'CF-Connecting-IP': ip, Origin: ALLOWED_ORIGIN },
    })), env)
    assert.equal(response.status, 400, `segment key must be rejected: ${key.slice(0, 40)}`)
  }
  // An empty key does not match the route at all: 404, and no deletion.
  const emptyKey = await fetchWorker(fromCountry(new Request(`${BASE}/api/reactions/`, {
    method: 'DELETE', headers: { 'CF-Connecting-IP': ip, Origin: ALLOWED_ORIGIN },
  })), env)
  assert.equal(emptyKey.status, 404)
  const badBodies: unknown[] = [
    { emoji: ['good'], geometry: [[35.00025, 139.00025], [35.00205, 139.00025]] },
    { emoji: 123, geometry: [[35.00025, 139.00025], [35.00205, 139.00025]] },
    { emoji: '', geometry: [[35.00025, 139.00025], [35.00205, 139.00025]] },
    { emoji: 'good', geometry: [[35.00025, 139.00025]] },
    { emoji: 'good', geometry: Array.from({ length: 129 }, (_, index) => [35 + index * 0.0001, 139]) },
    { emoji: 'good', geometry: [[10, 10], [10.001, 10.001]] },
    { emoji: 'good', geometry: [[35.00025, 139.00025], [35.00205, '139.00025']] },
    { emoji: 'good' },
    'not-an-object',
  ]
  for (const body of badBodies) {
    const response = await fetchWorker(fromCountry(new Request(`${BASE}/api/reactions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, Origin: ALLOWED_ORIGIN }, body: JSON.stringify(body),
    })), env)
    assert.equal(response.status, 400, `reaction body must be rejected: ${JSON.stringify(body)?.slice(0, 60)}`)
  }
  assert.equal(count('road_reactions', env), 0)
})

test('adversarial xss: the public login page escapes a hostile ADMIN_EMAIL and never shows the full address', async () => {
  const env = createEnv({ ADMIN_EMAIL: 'op"><script>alert(1)</script>@example.com' })
  const page = await fetchWorker(new Request(`${BASE}/admin/login`), env)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.ok(!html.includes('<script>alert(1)</script>'), 'the raw address must not reach the page')
  assert.ok(!html.includes('op"><script>alert(1)</script>@example.com'), 'the full local part must not appear')
  // The page names the mailbox only in masked, HTML-escaped form.
  assert.ok(html.includes('op******@example.com'), 'the masked address must be shown')
})

test('adversarial errors: 500 and 404 bodies carry no stack, SQL, or path details', async (t) => {
  const errors: string[] = []
  t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args.map(String).join(' ')) })
  const env = { ...createEnv(), DB: { prepare() { throw new Error('SQLITE_CORRUPT: /var/d1/prod.sqlite') } } }
  const response = await fetchWorker(new Request(`${BASE}/api/reports`), env)
  assert.equal(response.status, 500)
  const text = await response.text()
  assert.equal(JSON.parse(text).error, 'サーバー内部でエラーが発生しました')
  assert.ok(!/SQLITE|sqlite|\.ts|node:internal|at\s+[A-Za-z_$]/.test(text), `500 body must not leak internals: ${text}`)
  // Details stay in the server log only.
  assert.ok(errors.some((line) => line.includes('SQLITE_CORRUPT')))
  const missing = await fetchWorker(new Request(`${BASE}/api/definitely-not-a-route`), createEnv())
  assert.equal(missing.status, 404)
  assert.deepEqual(await missing.json(), { error: 'Not found' })
})

// --- OTP / session --------------------------------------------------------------

test('adversarial otp: malformed codes count as wrong attempts, cross-challenge replay fails, and cookies carry full attributes', async (t) => {
  const env = createEnv()
  const sent = mockMailer(t)

  const first = await requestCode(env, '203.0.113.30')
  assert.equal(first.status, 303)
  const otpSetCookies = setCookiesOf(first)
  const otpCookie = otpSetCookies.find((cookie) => cookie.startsWith(`${ADMIN_OTP_COOKIE}=`))!
  assert.ok(otpCookie.includes('HttpOnly') && otpCookie.includes('Secure') && otpCookie.includes('SameSite=Lax'), otpCookie)
  assert.ok(otpCookie.includes(`Max-Age=${OTP_TTL_SECONDS}`), otpCookie)
  const cookieA = otpCookieOf(first)
  const codeA = sent[0].code

  // Malformed codes are ordinary wrong attempts, not errors and not bypasses.
  assert.match((await fetchWorker(verifyRequest(cookieA, '12345678'), env)).headers.get('Location')!, /error=code$/)
  assert.match((await fetchWorker(verifyRequest(cookieA, 'abcdef'), env)).headers.get('Location')!, /error=code$/)
  assert.match((await fetchWorker(verifyRequest(cookieA, '12 34'), env)).headers.get('Location')!, /error=code$/)

  // A second challenge's cookie cannot verify the first challenge's code.
  const second = await requestCode(env, '203.0.113.31')
  const cookieB = otpCookieOf(second)
  const cross = await fetchWorker(verifyRequest(cookieB, codeA), env)
  assert.match(cross.headers.get('Location')!, /error=code$/)
  assert.equal(cross.headers.get('Set-Cookie')?.includes(ADMIN_SESSION_COOKIE) ?? false, false)

  // The right code on the right cookie logs in once and clears the challenge cookie.
  const login = await fetchWorker(verifyRequest(cookieA, codeA), env)
  assert.equal(login.status, 303)
  assert.equal(login.headers.get('Location'), '/admin/')
  const sessionCookie = setCookiesOf(login).find((cookie) => cookie.startsWith(`${ADMIN_SESSION_COOKIE}=`))!
  assert.ok(sessionCookie.includes('HttpOnly') && sessionCookie.includes('Secure') && sessionCookie.includes('SameSite=Lax'), sessionCookie)
  assert.ok(sessionCookie.includes(`Max-Age=${ADMIN_SESSION_TTL_SECONDS}`), sessionCookie)
  assert.ok(setCookiesOf(login).some((cookie) => cookie.startsWith(`${ADMIN_OTP_COOKIE}=`) && cookie.includes('Max-Age=0')))

  // Replaying the consumed code mints no second session.
  const replay = await fetchWorker(verifyRequest(cookieA, codeA), env)
  assert.match(replay.headers.get('Location')!, /error=expired$/)
  assert.equal(replay.headers.get('Set-Cookie')?.includes(`${ADMIN_SESSION_COOKIE}=`) ?? false, false)
})

test('adversarial otp: brute force locks the challenge, and an expired challenge refuses even the right code', async (t) => {
  const env = createEnv()
  const sent = mockMailer(t)

  // Brute force: after OTP_MAX_ATTEMPTS wrong codes the challenge is locked,
  // and the lock is checked before the code, so even the correct code fails.
  const first = await requestCode(env, '203.0.113.40')
  const cookieA = otpCookieOf(first)
  const codeA = sent[0].code
  const wrong = codeA === '000001' ? '000002' : '000001'
  for (let attempt = 1; attempt <= OTP_MAX_ATTEMPTS; attempt++) {
    const response = await fetchWorker(verifyRequest(cookieA, wrong), env)
    const expected = attempt >= OTP_MAX_ATTEMPTS ? 'locked' : 'code'
    assert.match(response.headers.get('Location')!, new RegExp(`error=${expected}$`), `attempt ${attempt} must be ${expected}`)
    assert.equal(response.headers.get('Set-Cookie')?.includes(`${ADMIN_SESSION_COOKIE}=`) ?? false, false)
  }
  const correctAfterLock = await fetchWorker(verifyRequest(cookieA, codeA), env)
  assert.match(correctAfterLock.headers.get('Location')!, /error=locked$/)
  assert.equal(correctAfterLock.headers.get('Set-Cookie')?.includes(`${ADMIN_SESSION_COOKIE}=`) ?? false, false)

  // Expiry: a challenge whose expires_at has passed refuses the code even when
  // the hash would match, and mints no session.
  const id = crypto.randomUUID()
  const code = '654321'
  const now = Date.now()
  await env.database.prepare(`INSERT INTO admin_otp_challenges (id, code_hash, email, created_at, expires_at, attempts)
    VALUES (?, ?, ?, ?, ?, 0)`)
    .run(id, await otpCodeHash(env, id, code), env.ADMIN_EMAIL, new Date(now).toISOString(), new Date(now - 1000).toISOString())
  const expiredCookie = `${ADMIN_OTP_COOKIE}=${(await createOtpChallenge(env, id))!}`
  const expired = await fetchWorker(verifyRequest(expiredCookie, code), env)
  assert.match(expired.headers.get('Location')!, /error=expired$/)
  assert.equal(expired.headers.get('Set-Cookie')?.includes(`${ADMIN_SESSION_COOKIE}=`) ?? false, false)
})

test('adversarial session: the worker boundary honours expiry and tampering', async () => {
  const env = createEnv()
  const expired = await createAdminSession(env, { email: env.ADMIN_EMAIL }, Date.now() - 9 * 60 * 60 * 1000)
  assert.equal((await fetchWorker(new Request(`${BASE}/api/admin/session`, { headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${expired}` } }), env)).status, 401)
  assert.equal((await fetchWorker(new Request(`${BASE}/admin/`, { headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${expired}` } }), env)).status, 403)
  const valid = (await createAdminSession(env, { email: env.ADMIN_EMAIL }))!
  const session = await fetchWorker(new Request(`${BASE}/api/admin/session`, { headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${valid}` } }), env)
  assert.equal(session.status, 200)
  assert.equal((await session.json()).email, env.ADMIN_EMAIL)
})

// --- Rate limit / cost amplification -------------------------------------------

test('adversarial cost: oversized bodies are refused before parsing, writes, or upstream calls', async (t) => {
  const env = createEnv()
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('no upstream call may happen') })

  const big = JSON.stringify({ lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76, end_lat: 35.6802, end_lng: 139.7602, difficulty: 1, report_type: 'road', hcaptcha_token: 'valid-captcha', pad: 'x'.repeat(200 * 1024) })
  const report = await fetchWorker(fromCountry(new Request(`${BASE}/api/reports`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1', Origin: ALLOWED_ORIGIN }, body: big,
  })), env)
  assert.equal(report.status, 413)
  assert.equal(count('reports', env), 0)

  const id = await (async () => {
    // Create one report through the normal mock before re-mocking is not needed:
    // this env's fetch mock now throws, so insert the row directly.
    env.database.prepare(`INSERT INTO reports (id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, difficulty_level, report_type, moderation_status, created_at)
      VALUES (?, 35.68, 139.76, 35.68, 139.76, 35.6802, 139.7602, 3, 1, 'road', 'published', ?)`)
      .run(crypto.randomUUID(), new Date().toISOString())
    return env.database.prepare('SELECT id FROM reports').get().id as string
  })()

  const flag = await fetchWorker(new Request(`${BASE}/api/reports/${id}/flags`, {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.1', 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN }, body: JSON.stringify({ reason: '重複・スパム', pad: 'x'.repeat(20 * 1024) }),
  }), env)
  assert.equal(flag.status, 413)

  const nav = await fetchWorker(new Request(`${BASE}/api/nav/route`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1', Origin: ALLOWED_ORIGIN }, body: JSON.stringify({ from: [35.68, 139.76], to: [35.69, 139.77], pad: 'x'.repeat(20 * 1024) }),
  }), env)
  assert.equal(nav.status, 413)
  assert.equal(count('route_requests', env), 0)
  assert.equal(count('report_flags', env), 0)
})

test('adversarial cost: report pagination is hard-capped regardless of the requested limit', async () => {
  const env = createEnv()
  const base = Date.now() - 250 * 1000
  for (let index = 0; index < 250; index++) {
    env.database.prepare(`INSERT INTO reports (id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, difficulty_level, report_type, moderation_status, created_at)
      VALUES (?, 35.68, 139.76, 35.68, 139.76, 35.6802, 139.7602, 3, 1, 'road', 'published', ?)`)
      .run(`report-${index}`, new Date(base + index * 1000).toISOString())
  }
  const all = 'south=-90&west=-180&north=90&east=180'
  const huge = await (await fetchWorker(new Request(`${BASE}/api/reports?${all}&limit=999999`), env)).json()
  assert.equal(huge.reports.length, 200, 'the limit parameter is clamped to 200')
  assert.ok(huge.next_cursor, 'a capped page must offer a cursor')
  const negative = await (await fetchWorker(new Request(`${BASE}/api/reports?${all}&limit=-5`), env)).json()
  assert.equal(negative.reports.length, 1, 'a negative limit clamps to 1')
  const followed = await (await fetchWorker(new Request(`${BASE}/api/reports?${all}&limit=999999&cursor=${encodeURIComponent(huge.next_cursor)}`), env)).json()
  assert.equal(followed.reports.length, 50, 'the cursor page holds the remaining rows')
  assert.equal(followed.next_cursor, null)
})

test('adversarial cost: report and reaction spam from one IP hits 429 with no extra writes', async () => {
  const env = createEnv()
  const ip = '203.0.113.70'

  // Reports: 5 per 10 minutes per anonymized IP; the 6th is a 429.
  for (let index = 0; index < 5; index++) assert.equal((await fetchWorker(reportJson({}, ip), env)).status, 201)
  assert.equal((await fetchWorker(reportJson({}, ip), env)).status, 429)
  assert.equal(count('reports', env), 5)

  // Reactions: 20 per 10 minutes per anonymized IP. Alternating the emoji on the
  // same segment avoids the idempotent re-POST path, so every attempt is charged.
  const geometry = [[35.00025, 139.00025], [35.00205, 139.00025]]
  const post = (emoji: string) => fetchWorker(fromCountry(new Request(`${BASE}/api/reactions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, Origin: ALLOWED_ORIGIN },
    body: JSON.stringify({ emoji, geometry, hcaptcha_token: 'valid-captcha' }),
  })), env)
  for (let index = 0; index < 20; index++) {
    const response = await post(index % 2 === 0 ? 'good' : 'blocked')
    assert.ok(response.status === 200 || response.status === 201, `reaction ${index} must be accepted, got ${response.status}`)
  }
  assert.equal((await post('good')).status, 429)
  assert.equal(count('road_reactions', env), 1, 'one reactor holds one vote per segment')
  assert.equal(count('reaction_requests', env), 20, 'the rate-limit budget is spent exactly')
})

test('adversarial gate: the JP gate trusts only the platform cf object, and proxies fail closed without an IP or secret', async (t) => {
  const env = createEnv()
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    calls.push(String(url))
    if (String(url) === 'https://api.hcaptcha.com/siteverify') return Response.json({ success: true })
    return Response.json({ code: 'Ok', routes: [], waypoints: [] })
  })
  // A client-sendable CF-IPCountry header must not satisfy the gate; only request.cf does.
  const spoofed = new Request(`${BASE}/api/reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1', 'CF-IPCountry': 'JP', Origin: ALLOWED_ORIGIN },
    body: JSON.stringify({ lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76, end_lat: 35.6802, end_lng: 139.7602, difficulty: 1, report_type: 'road', hcaptcha_token: 'valid-captcha' }),
  })
  assert.equal((await fetchWorker(spoofed, env)).status, 403)
  assert.equal(count('reports', env), 0)

  // No CF-Connecting-IP: every quota-gated route fails closed.
  for (const url of [`${BASE}/api/route?coordinates=139.76,35.68;139.765,35.685`, `${BASE}/api/geocode?q=tokyo`, `${BASE}/api/bike-infra?south=35&west=139&north=35.1&east=139.1`]) {
    const response = await fetchWorker(new Request(url, { headers: { Origin: ALLOWED_ORIGIN } }), env)
    assert.equal(response.status, 403, `${url} must fail closed without a connecting IP`)
  }
  assert.equal(calls.length, 0, 'no upstream call without an identity')

  // Missing server secret on the write path fails closed too.
  const noSecret = createEnv({ IP_HASH_SECRET: undefined })
  const response = await fetchWorker(reportJson({}, '203.0.113.5'), noSecret)
  assert.equal(response.status, 503)
  assert.equal(count('reports', noSecret), 0)
})

// --- Boundary / method / CORS ----------------------------------------------------

test('adversarial methods: wrong verbs on known routes are 404 and change nothing', async () => {
  const env = createEnv()
  const headers = await adminHeaders(env)
  const id = await createReport(env)
  const attempts: [string, Request][] = [
    ['GET', new Request(`${BASE}/api/admin/reports/${id}/moderate`, { headers })],
    ['POST', new Request(`${BASE}/api/health`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN }, body: '{}' })],
    ['PUT', new Request(`${BASE}/api/reports`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9', Origin: ALLOWED_ORIGIN }, body: '{}' })],
    ['DELETE', new Request(`${BASE}/api/reports`, { method: 'DELETE', headers: { 'CF-Connecting-IP': '203.0.113.9', Origin: ALLOWED_ORIGIN } })],
    ['POST', new Request(`${BASE}/api/reactions/popular`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9', Origin: ALLOWED_ORIGIN }, body: '{}' })],
  ]
  for (const [verb, request] of attempts) {
    const response = await fetchWorker(request, env)
    assert.equal(response.status, 404, `${verb} ${request.url} must be 404`)
  }
  assert.equal(count('reports', env), 1)
  assert.equal(env.database.prepare('SELECT moderation_status FROM reports').get().moderation_status, 'published')
})

test('adversarial cors: preflight and responses never reflect foreign, null, or lookalike origins', async () => {
  const env = createEnv()
  const preflight = (origin: string) => fetchWorker(new Request(`${BASE}/api/reports`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } }), env)
  const evil = await preflight('https://evil.example')
  assert.equal(evil.headers.get('Access-Control-Allow-Origin'), null)
  const nullOrigin = await preflight('null')
  assert.equal(nullOrigin.headers.get('Access-Control-Allow-Origin'), null)
  const lookalike = await preflight('https://cycload.branchead.com.evil.example')
  assert.equal(lookalike.headers.get('Access-Control-Allow-Origin'), null)
  const allowed = await preflight(ALLOWED_ORIGIN)
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN)

  const health = await fetchWorker(new Request(`${BASE}/api/health`, { headers: { Origin: 'null' } }), env)
  assert.equal(health.headers.get('Access-Control-Allow-Origin'), null)

  // A lookalike origin cannot drive a state-changing request either.
  const id = await createReport(env)
  const confirm = await fetchWorker(fromCountry(new Request(`${BASE}/api/reports/${id}/confirm`, {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.8', Origin: 'https://cycload.branchead.com.evil.example' },
  })), env)
  assert.equal(confirm.status, 403)
})

test('adversarial multipart: malformed multipart submissions are 400 without a write', async () => {
  const env = createEnv()
  const post = (headers: Record<string, string>, body: BodyInit) => fetchWorker(fromCountry(new Request(`${BASE}/api/reports`, {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.1', Origin: ALLOWED_ORIGIN, ...headers }, body,
  })), env)

  // Multipart content type without a boundary parameter.
  assert.equal((await post({ 'Content-Type': 'multipart/form-data' }, 'garbage')).status, 400)
  // A report field that is a file, not a string.
  const withFile = new FormData()
  withFile.set('report', new File(['{}'], 'r.json', { type: 'application/json' }))
  assert.equal((await post({ 'Content-Type': 'multipart/form-data; boundary=x' }, withFile)).status, 400)
  // A report field that is not JSON.
  const notJson = new FormData()
  notJson.set('report', 'this is not json')
  const notJsonResponse = await post({ 'Content-Type': 'multipart/form-data; boundary=x' }, notJson)
  assert.equal(notJsonResponse.status, 400)
  // No report field at all.
  const empty = new FormData()
  empty.set('hcaptcha_token', 'valid-captcha')
  assert.equal((await post({ 'Content-Type': 'multipart/form-data; boundary=x' }, empty)).status, 400)
  // A JSON array body instead of an object.
  assert.equal((await post({ 'Content-Type': 'application/json' }, '[1,2,3]')).status, 400)
  // Invalid JSON.
  assert.equal((await post({ 'Content-Type': 'application/json' }, '{"lat":')).status, 400)
  assert.equal(count('reports', env), 0)
})

test('adversarial categories: information and road categories are validated against their own whitelists', async () => {
  const env = createEnv()
  const base = { lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76, end_lat: 35.6802, end_lng: 139.7602, road_geometry: null, hcaptcha_token: 'valid-captcha' }
  let ip = 100
  const nextIp = () => `203.0.113.${ip++}`
  // Valid information category.
  assert.equal((await fetchWorker(reportJson({ ...base, report_type: 'information', category: 'water' }, nextIp()), env)).status, 201)
  // A road-only category on an information report.
  assert.equal((await fetchWorker(reportJson({ ...base, report_type: 'information', category: 'rough_surface' }, nextIp()), env)).status, 400)
  // An information-only category on a road report (road reports keep their geometry).
  const roadBase = { lat: base.lat, lng: base.lng, start_lat: base.start_lat, start_lng: base.start_lng, end_lat: base.end_lat, end_lng: base.end_lng, hcaptcha_token: 'valid-captcha' }
  assert.equal((await fetchWorker(reportJson({ ...roadBase, report_type: 'road', difficulty: 2, category: 'water' }, nextIp()), env)).status, 400)
  // A road report may omit the category entirely.
  assert.equal((await fetchWorker(reportJson({ ...roadBase, report_type: 'road', difficulty: 2, category: null }, nextIp()), env)).status, 201)
  assert.equal(count('reports', env), 2)
})
