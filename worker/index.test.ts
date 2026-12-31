import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import worker, { purgeExpiredReportIdentifiers } from './index.ts'
import { ADMIN_OTP_COOKIE, ADMIN_SESSION_COOKIE, OTP_MAX_ATTEMPTS, createAdminSession, createOtpChallenge, otpCodeHash, signValue } from './adminAuth.ts'

// --- Test-only types ---------------------------------------------------------
// worker/index.ts is mid-migration and still untyped, so this file gives its
// doubles their own structural types. Row values are `unknown` (node:sqlite's
// SQLOutputValue is not exported); assertions only compare them, and the few
// places that call string methods cast locally.

type TestRow = Record<string, unknown>

interface TestStatement {
  get(...params: unknown[]): TestRow
  all(...params: unknown[]): TestRow[]
  run(...params: unknown[]): { changes: number }
}

// StatementSync.get() is typed `| undefined`, but these tests only read rows
// they just wrote, so the double reports rows as always present.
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

// Structural view of the D1 binding: one test replaces env.DB wholesale, so the
// class itself is not the right type for the property.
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

// The Worker env as the tests build it. Secrets are optional because tests
// delete or override them; the rest are optional remote config overrides.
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
  MAP_STYLE_URL?: string
  ALLOWED_ORIGINS?: string
  ROUTER_URL?: string
  NAV_ROUTER_MODE?: string
  NAV_ROUTER_URL?: string
  NAV_ROUTER_TOKEN?: string
  AI?: { run(model: string, value: unknown): Promise<unknown> }
  ASSETS: { fetch(request: Request): Promise<Response> }
}

// ctx.waitUntil is all the tests use from the Worker's third argument.
interface TestCtx {
  waitUntil(task: Promise<unknown>): void
}

// After t.mock.method(globalThis, 'fetch', ...), node's mock API hangs off the
// function itself; the global fetch type does not know that.
interface FetchMockContext {
  calls: Array<{ arguments: unknown[] }>
  mockImplementation(implementation: (input: unknown, init?: unknown) => Promise<unknown>): void
}
type MockedFetch = typeof globalThis.fetch & { mock: FetchMockContext }

// Shape of the payload the Worker hands to the AI binding (built internally in
// the still-untyped index.ts, hence the cast at the assignment in the test).
interface NavAiInput {
  state: { report: Record<string, unknown> }
  questions: Record<string, unknown>
}

// @cloudflare/workers-types types Response.json() as Promise<unknown>, but these
// tests read API payloads straight out of it, so the alias widens json() to any.
type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> }

// worker.fetch in the still-unmigrated index.ts is (request, env, ctx) => ...
// with untyped params; this alias is the same function object with a signature
// matching how the tests call it (ctx optional).
const fetchWorker = worker.fetch as unknown as <E>(request: Request, env: E, ctx?: TestCtx) => Promise<TestResponse>

// purgeExpiredReportIdentifiers is typed against index.ts's own Env (D1Database
// etc.); the test double's env is structurally different, hence this alias.
const purgeExpired = purgeExpiredReportIdentifiers as unknown as (env: TestEnv, now?: number) => Promise<void>

test.beforeEach((t) => {
  // The top-level hook context is typed TestContext | SuiteContext; only a real
  // test context carries mock.
  const { mock } = t as TestContext
  mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    assert.equal(url, 'https://api.hcaptcha.com/siteverify')
    assert.equal(options.method, 'POST')
    const form = new URLSearchParams(options.body as string | URLSearchParams)
    assert.equal(form.get('secret'), 'hcaptcha-secret')
    assert.equal(form.get('sitekey'), 'site-key')
    return Response.json({ success: form.get('response') === 'valid-captcha' })
  })
})

function createEnv(): TestEnv {
  // Cast to TestDatabase: node:sqlite types get() as possibly undefined, while
  // these tests always read rows they just inserted.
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
    // The admin page is a file in dist, served through this binding once the
    // Worker has checked the session.
    ASSETS: { fetch: async () => new Response('<!doctype html><title>admin</title>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }) },
  }
}

// The moderation screen has no token: a request is admin-only because it carries
// the signed session cookie the mailed code issued.
async function adminHeaders(env: TestEnv, email: string = env.ADMIN_EMAIL): Promise<Record<string, string>> {
  const session = await createAdminSession(env, { email })
  return { Cookie: `${ADMIN_SESSION_COOKIE}=${session}` }
}

// One mailed code as the test reads it back out of the Resend request body.
interface SentMail extends Record<string, unknown> { code: string }

// Delivers "the email" into the test: the Worker posts the code to Resend, so the
// code is read back out of the request body the way the operator reads it out of
// their inbox.
function mockMailer(t: TestContext, { ok = true }: { ok?: boolean } = {}): SentMail[] {
  const sent: SentMail[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    assert.equal(String(url), 'https://api.resend.com/emails')
    const body = JSON.parse(options.body as string)
    // The mailer always embeds a six-digit code in the text body.
    sent.push({ ...body, code: String(body.text).match(/\b(\d{6})\b/)?.[1] as string })
    return { ok, status: ok ? 200 : 422, json: async () => ({}) }
  })
  return sent
}

async function requestCode(env: TestEnv, ip = '203.0.113.30'): Promise<Response> {
  return fetchWorker(new Request('https://cycload.branchead.com/api/admin/auth/otp', {
    method: 'POST', headers: { 'CF-Connecting-IP': ip, Origin: 'https://cycload.branchead.com' },
  }), env)
}

function verifyCode(challengeCookie: string | null, code: string, extra: Record<string, string> = {}): Request {
  return new Request('https://cycload.branchead.com/api/admin/auth/verify', {
    method: 'POST',
    // Callers assert the cookie exists first; a null would throw here anyway.
    headers: { Origin: 'https://cycload.branchead.com', 'Content-Type': 'application/x-www-form-urlencoded', Cookie: challengeCookie!.split(';')[0], ...extra },
    body: `code=${encodeURIComponent(code)}`,
  })
}

function cookieValue(setCookie: string | null, name: string): string | null {
  const match = new RegExp(`(?:^|, )${name}=([^;]*)`).exec(setCookie || '')
  return match ? `${name}=${match[1]}` : null
}

function fromCountry(request: Request, country = 'JP'): Request {
  Object.defineProperty(request, 'cf', { value: { country }, configurable: true })
  return request
}

const ROUTE_COORDINATES = '139.76,35.68;139.765,35.685'

function routeRequest(coordinates: string | null = ROUTE_COORDINATES, { ip = '203.0.113.20', origin }: { ip?: string; origin?: string } = {}): Request {
  const url = new URL('https://example.com/api/route')
  if (coordinates != null) url.searchParams.set('coordinates', coordinates)
  const headers: Record<string, string> = { 'CF-Connecting-IP': ip }
  if (origin) headers.Origin = origin
  return new Request(url, { headers })
}

type RouterRespond = (url: string, options?: RequestInit) => Response | Promise<Response>

// The shared beforeEach mock is scoped to the hCaptcha call, so every routing
// test re-mocks fetch for the length of its own test.
function mockRouter(t: TestContext, respond: RouterRespond): string[] {
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    calls.push(String(url))
    return respond(String(url), options)
  })
  return calls
}

const okRoute = { code: 'Ok', routes: [{ geometry: { type: 'LineString', coordinates: [[139.76, 35.68], [139.765, 35.685]] } }], waypoints: [] }

function reportRequest(overrides: Record<string, unknown> = {}, ip: string | null = '203.0.113.1'): Request {
  const body = {
    lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76,
    end_lat: 35.6802, end_lng: 139.7602, difficulty: 1,
    road_geometry: [[35.68, 139.76], [35.6802, 139.7602]],
    report_type: 'road', hcaptcha_token: 'valid-captcha', ...overrides,
  }
  const form = new FormData()
  form.set('report', JSON.stringify({ ...body, hcaptcha_token: undefined }))
  if (body.hcaptcha_token !== undefined) form.set('hcaptcha_token', body.hcaptcha_token as string)
  return fromCountry(new Request('https://example.com/api/reports', { method: 'POST', headers: ip ? { 'CF-Connecting-IP': ip } : {}, body: form }))
}

async function createReport(_t: TestContext, env: TestEnv, overrides: Record<string, unknown> = {}, ip?: string | null): Promise<string> {
  const response = await fetchWorker(reportRequest(overrides, ip), env)
  assert.equal(response.status, 201)
  return (await response.json()).id
}

function cloneReport(env: TestEnv, sourceId: string): string {
  const id = crypto.randomUUID()
  env.database.prepare(`INSERT INTO reports (id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, created_at, report_type)
    SELECT ?, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, created_at, report_type FROM reports WHERE id = ?`).run(id, sourceId)
  return id
}

function gateConcurrentInserts(env: TestEnv, table: string): void {
  const prepare = env.DB.prepare.bind(env.DB)
  let arrived = 0
  let release: () => void
  let timer: ReturnType<typeof setTimeout>
  const ready = new Promise<void>((resolve, reject) => {
    release = () => { clearTimeout(timer); resolve() }
    timer = setTimeout(() => reject(new Error(`Timed out waiting for concurrent ${table} writes`)), 5000)
  })
  let previous: Promise<unknown> = Promise.resolve()
  env.DB.prepare = (sql) => {
    const statement = prepare(sql)
    if (!sql.includes(`INTO ${table} `)) return statement
    const bind = statement.bind.bind(statement)
    statement.bind = (...values) => {
      const bound = bind(...values)
      const run = bound.run.bind(bound)
      bound.run = async () => {
        if (++arrived === 2) release()
        await ready
        const result = previous.then(run)
        previous = result.catch(() => {})
        return result
      }
      return bound
    }
    return statement
  }
}

test('the moderation screen is only served to the ADMIN_EMAIL session', async () => {
  const env = createEnv()
  const anonymous = await fetchWorker(new Request('https://cycload.branchead.com/admin/'), env)
  // 403 rather than the page: an unauthenticated visitor gets no moderation UI.
  assert.equal(anonymous.status, 403)
  assert.equal((await anonymous.text()).includes('アクセスできません'), true)
  assert.equal(anonymous.headers.get('Cache-Control'), 'no-store')
  assert.equal((await fetchWorker(new Request('https://cycload.branchead.com/admin'), env)).status, 403)

  const allowed = await fetchWorker(new Request('https://cycload.branchead.com/admin/', { headers: await adminHeaders(env) }), env)
  assert.equal(allowed.status, 200)
  assert.equal(await allowed.text(), '<!doctype html><title>admin</title>')
  // Rendered for one operator: no shared cache may keep it.
  assert.equal(allowed.headers.get('Cache-Control'), 'private, no-store')

  // A signed cookie for an address that is not in ADMIN_EMAIL is still a no.
  const session = await createAdminSession(env, { email: 'stranger@example.com' })
  assert.equal(session, null)
  const forged = await signValue(env, { v: 1, email: 'stranger@example.com', exp: Math.floor(Date.now() / 1000) + 600 })
  assert.equal((await fetchWorker(new Request('https://cycload.branchead.com/admin/', { headers: { Cookie: `${ADMIN_SESSION_COOKIE}=${forged}` } }), env)).status, 403)

  // Without the session secret nothing can be verified, so every session, even a
  // well-formed one, is refused instead of being trusted.
  const secretless = { ...env, ADMIN_SESSION_SECRET: undefined }
  assert.equal((await fetchWorker(new Request('https://cycload.branchead.com/admin/', { headers: await adminHeaders(env) }), secretless)).status, 403)
  assert.equal((await fetchWorker(new Request('https://cycload.branchead.com/api/admin/flags', { headers: await adminHeaders(env) }), secretless)).status, 401)
})

test('the login page is public, carries no queue, and says what to do', async () => {
  const env = createEnv()
  const page = await fetchWorker(new Request('https://cycload.branchead.com/admin/login'), env)
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('Cache-Control'), 'no-store')
  const html = await page.text()
  // The first visit offers the send button and names the address, not the queue.
  assert.ok(html.includes('ログインコードを送る'))
  // The address is masked: recognisable to its owner, not harvestable.
  assert.ok(html.includes('op******@example.com'))
  assert.equal(html.includes(env.ADMIN_EMAIL), false)
  assert.equal(html.includes('admin-card'), false)
  assert.equal(html.includes('通報理由'), false)
  // A signed-in operator is sent straight to the screen.
  const signedIn = await fetchWorker(new Request('https://cycload.branchead.com/admin/login', { headers: await adminHeaders(env) }), env)
  assert.equal(signedIn.status, 302)
  assert.equal(signedIn.headers.get('Location'), '/admin/')
  // Unconfigured deployments say so instead of offering a button that cannot work.
  const unconfigured = await fetchWorker(new Request('https://cycload.branchead.com/admin/login'), { ...env, RESEND_API_KEY: '' })
  assert.equal(unconfigured.status, 503)
  assert.ok((await unconfigured.text()).includes('管理者ログインが設定されていません'))
})

test('requesting a code mails it to ADMIN_EMAIL and remembers the challenge', async (t) => {
  const env = createEnv()
  const sent = mockMailer(t)
  const response = await requestCode(env)
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('Location'), '/admin/login?sent=1')
  const challengeCookie = cookieValue(response.headers.get('Set-Cookie'), ADMIN_OTP_COOKIE)
  assert.ok(challengeCookie, 'no challenge cookie issued')
  assert.match(sent[0].code, /^\d{6}$/)
  assert.deepEqual(sent[0].to, [env.ADMIN_EMAIL])
  assert.equal(sent[0].from, env.MAIL_FROM)
  // Exactly one row, and it holds the hash rather than the code.
  const row = env.database.prepare('SELECT * FROM admin_otp_challenges').all()
  assert.equal(row.length, 1)
  assert.notEqual(row[0].code_hash, sent[0].code)
  assert.equal(row[0].email, env.ADMIN_EMAIL)
  assert.equal(row[0].attempts, 0)
  assert.equal(row[0].consumed_at, null)

  // With a challenge in hand the page offers the code box, not the send button.
  const page = await fetchWorker(new Request('https://cycload.branchead.com/admin/login?sent=1', { headers: { Cookie: challengeCookie } }), env)
  assert.ok((await page.text()).includes('メールに届いた6桁のコード'))
})

test('the mailed code logs in exactly once', async (t) => {
  const env = createEnv()
  const sent = mockMailer(t)
  const challengeCookie = cookieValue((await requestCode(env)).headers.get('Set-Cookie'), ADMIN_OTP_COOKIE)

  const verified = await fetchWorker(verifyCode(challengeCookie, sent[0].code), env)
  assert.equal(verified.status, 303)
  assert.equal(verified.headers.get('Location'), '/admin/')
  const session = cookieValue(verified.headers.get('Set-Cookie'), ADMIN_SESSION_COOKIE)
  assert.ok(session)
  // The challenge cookie is dropped and the session is HttpOnly.
  assert.ok((verified.headers.get('Set-Cookie') || '').includes(`${ADMIN_OTP_COOKIE}=;`))
  assert.ok((verified.headers.get('Set-Cookie') || '').includes('HttpOnly'))
  assert.equal((await fetchWorker(new Request('https://cycload.branchead.com/admin/', { headers: { Cookie: session } }), env)).status, 200)
  assert.equal((await fetchWorker(new Request('https://cycload.branchead.com/api/admin/flags', { headers: { Cookie: session } }), env)).status, 200)
  assert.equal(env.database.prepare('SELECT consumed_at FROM admin_otp_challenges').get().consumed_at != null, true)

  // The same code again — a replayed request, or someone who shoulder-surfed it —
  // mints nothing.
  const replay = await fetchWorker(verifyCode(challengeCookie, sent[0].code), env)
  assert.equal(replay.headers.get('Location'), '/admin/login?error=expired')
  assert.equal((replay.headers.get('Set-Cookie') || '').includes(`${ADMIN_SESSION_COOKIE}=`), false)
})

test('a wrong code counts against the challenge and then locks it', async (t) => {
  const env = createEnv()
  const sent = mockMailer(t)
  const challengeCookie = cookieValue((await requestCode(env)).headers.get('Set-Cookie'), ADMIN_OTP_COOKIE)
  const wrong = sent[0].code === '000000' ? '111111' : '000000'

  const first = await fetchWorker(verifyCode(challengeCookie, wrong), env)
  assert.equal(first.headers.get('Location'), '/admin/login?error=code')
  assert.equal(env.database.prepare('SELECT attempts FROM admin_otp_challenges').get().attempts, 1)
  // The code box stays available while attempts remain.
  assert.equal((first.headers.get('Set-Cookie') || '').includes(`${ADMIN_OTP_COOKIE}=;`), false)

  // Malformed input is a failed attempt too, not a free pass.
  await fetchWorker(verifyCode(challengeCookie, '12'), env)
  assert.equal(env.database.prepare('SELECT attempts FROM admin_otp_challenges').get().attempts, 2)

  for (let index = 0; index < 3; index++) await fetchWorker(verifyCode(challengeCookie, wrong), env)
  assert.equal(env.database.prepare('SELECT attempts FROM admin_otp_challenges').get().attempts, 5)
  const locked = await fetchWorker(verifyCode(challengeCookie, wrong), env)
  assert.equal(locked.headers.get('Location'), '/admin/login?error=locked')
  // Even the right code cannot rescue a spent challenge.
  const correct = await fetchWorker(verifyCode(challengeCookie, sent[0].code), env)
  assert.equal(correct.headers.get('Location'), '/admin/login?error=locked')
  assert.equal((correct.headers.get('Set-Cookie') || '').includes(`${ADMIN_SESSION_COOKIE}=`), false)
})

test('an expired challenge, a missing cookie, and another browser cannot log in', async (t) => {
  const env = createEnv()
  const sent = mockMailer(t)
  const challengeCookie = cookieValue((await requestCode(env)).headers.get('Set-Cookie'), ADMIN_OTP_COOKIE)
  // Past its expiry the row is dead even with the right code.
  env.database.prepare('UPDATE admin_otp_challenges SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString())
  const expired = await fetchWorker(verifyCode(challengeCookie, sent[0].code), env)
  assert.equal(expired.headers.get('Location'), '/admin/login?error=expired')

  // A code without the cookie that asked for it is not a login.
  const noCookie = await fetchWorker(new Request('https://cycload.branchead.com/api/admin/auth/verify', {
    method: 'POST', headers: { Origin: 'https://cycload.branchead.com', 'Content-Type': 'application/x-www-form-urlencoded' }, body: `code=${sent[0].code}`,
  }), env)
  assert.equal(noCookie.headers.get('Location'), '/admin/login?error=expired')

  // A forged challenge cookie names nothing in the table.
  const forged = await createOtpChallenge(env, 'no-such-challenge')
  const unknown = await fetchWorker(verifyCode(`${ADMIN_OTP_COOKIE}=${forged}`, sent[0].code), env)
  assert.equal(unknown.headers.get('Location'), '/admin/login?error=expired')
})

test('a code that could not be mailed leaves no challenge behind', async (t) => {
  const env = createEnv()
  mockMailer(t, { ok: false })
  const response = await requestCode(env)
  assert.equal(response.headers.get('Location'), '/admin/login?error=email')
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM admin_otp_challenges').get().count, 0)
  // Nothing to type: the page offers the send button again.
  const page = await fetchWorker(new Request('https://cycload.branchead.com/admin/login?error=email'), env)
  assert.ok((await page.text()).includes('コードを送信できませんでした'))
})

test('code requests are capped per host so the mailbox cannot be flooded', async (t) => {
  const env = createEnv()
  mockMailer(t)
  for (let index = 0; index < 5; index++) assert.equal((await requestCode(env, '198.51.100.7')).headers.get('Location'), '/admin/login?sent=1')
  const capped = await requestCode(env, '198.51.100.7')
  assert.equal(capped.headers.get('Location'), '/admin/login?error=rate')
  // A refused request sends no mail and issues no challenge of its own.
  assert.equal((capped.headers.get('Set-Cookie') || '').includes(`${ADMIN_OTP_COOKIE}=`), false)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM admin_otp_challenges').get().count, 5)
  // Another host still gets its own budget.
  assert.equal((await requestCode(env, '198.51.100.8')).headers.get('Location'), '/admin/login?sent=1')
})

test('the stored challenge hash matches only its own challenge and code', async (t) => {
  const env = createEnv()
  const sent = mockMailer(t)
  await requestCode(env)
  const row = env.database.prepare('SELECT id, code_hash FROM admin_otp_challenges').get()
  assert.equal(await otpCodeHash(env, row.id, sent[0].code), row.code_hash)
  // The same six digits against another challenge id never verify.
  assert.notEqual(await otpCodeHash(env, 'other-challenge', sent[0].code), row.code_hash)
})

test('concurrent OTP verifies cannot spend the attempt budget twice', async (t) => {
  const env = createEnv()
  const sent = mockMailer(t)
  const challengeCookie = cookieValue((await requestCode(env)).headers.get('Set-Cookie'), ADMIN_OTP_COOKIE)
  const wrong = sent[0].code === '000000' ? '111111' : '000000'
  // One attempt of budget left. Two verifies racing must not both read the
  // stale count: the bump is one guarded UPDATE, so the budget ends at exactly
  // OTP_MAX_ATTEMPTS even under concurrency (a read-then-write pair would let
  // both through and leave attempts above the cap).
  env.database.prepare('UPDATE admin_otp_challenges SET attempts = ?').run(OTP_MAX_ATTEMPTS - 1)
  const responses = await Promise.all([fetchWorker(verifyCode(challengeCookie, wrong), env), fetchWorker(verifyCode(challengeCookie, wrong), env)])
  assert.equal(env.database.prepare('SELECT attempts FROM admin_otp_challenges').get().attempts, OTP_MAX_ATTEMPTS)
  assert.ok(responses.every((response) => response.headers.get('Location') === '/admin/login?error=locked'))
  // And the right code racing in at the same moment cannot mint a session past
  // the spent budget either: at most one of the three wins, and the counter
  // still ends at the cap.
  env.database.prepare('UPDATE admin_otp_challenges SET attempts = ?').run(OTP_MAX_ATTEMPTS - 1)
  const raced = await Promise.all([
    fetchWorker(verifyCode(challengeCookie, wrong), env),
    fetchWorker(verifyCode(challengeCookie, wrong), env),
    fetchWorker(verifyCode(challengeCookie, sent[0].code), env),
  ])
  assert.equal(env.database.prepare('SELECT attempts FROM admin_otp_challenges').get().attempts, OTP_MAX_ATTEMPTS)
  assert.ok(raced.filter((response) => (response.headers.get('Set-Cookie') || '').includes(`${ADMIN_SESSION_COOKIE}=`)).length <= 1)
})

test('a malformed percent-encoding in a path id is a 404, never a 500', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  // decodeURIComponent throws on '%zz'; the route must answer 404 instead of
  // letting the throw escape to the global 500 handler.
  const confirm = await fetchWorker(fromCountry(new Request('https://example.com/api/reports/%zz/confirm', { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.1' } })), env)
  assert.equal(confirm.status, 404)
  const flag = await fetchWorker(new Request('https://example.com/api/reports/%zz/flags', {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.1', 'Content-Type': 'text/plain' }, body: JSON.stringify({ reason: '虚偽・古い情報' }),
  }), env)
  assert.equal(flag.status, 404)
  const helpful = await fetchWorker(new Request('https://example.com/api/reports/%zz/helpful', { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.1' } }), env)
  assert.equal(helpful.status, 404)
  const moderate = await fetchWorker(new Request('https://example.com/api/admin/reports/%zz/moderate', {
    method: 'POST', headers: { ...await adminHeaders(env), 'Content-Type': 'text/plain' }, body: JSON.stringify({ action: 'hide' }),
  }), env)
  assert.equal(moderate.status, 404)
  // Sanity: the well-formed id still works, so the guard is not just rejecting everything.
  const okConfirm = await fetchWorker(fromCountry(new Request(`https://example.com/api/reports/${encodeURIComponent(id)}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.2' } })), env)
  assert.equal(okConfirm.status, 200)
})

test('JSON, proxied and admin HTML responses all carry nosniff', async (t) => {
  const env = createEnv()
  const health = await fetchWorker(new Request('https://example.com/api/health'), env)
  assert.equal(health.headers.get('X-Content-Type-Options'), 'nosniff')
  const login = await fetchWorker(new Request('https://cycload.branchead.com/admin/login'), env)
  assert.equal(login.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(login.headers.get('Cache-Control'), 'no-store')
  const forbidden = await fetchWorker(new Request('https://cycload.branchead.com/admin/'), env)
  assert.equal(forbidden.headers.get('X-Content-Type-Options'), 'nosniff')
  // The proxied upstream bodies are passed through verbatim; they must not lose
  // the header on the way out either.
  mockRouter(t, async () => Response.json(okRoute))
  const route = await fetchWorker(routeRequest(), env)
  assert.equal(route.status, 200)
  assert.equal(route.headers.get('X-Content-Type-Options'), 'nosniff')
})

test('health advertises the map style and honours the remote override', async () => {
  const env = createEnv()
  const first = await fetchWorker(new Request('https://example.com/api/health'), env)
  assert.equal(first.status, 200)
  const body = await first.json()
  assert.equal(body.ok, true)
  assert.equal(body.features.map_style_url, 'https://tiles.openfreemap.org/styles/liberty')
  env.MAP_STYLE_URL = 'https://tiles.example.com/selfhosted/style.json'
  const second = await fetchWorker(new Request('https://example.com/api/health'), env)
  assert.equal((await second.json()).features.map_style_url, env.MAP_STYLE_URL)
})

test('health advertises hcaptcha_site_key when configured and null when not', async () => {
  const env = createEnv()
  const configured = await fetchWorker(new Request('https://example.com/api/health'), env)
  assert.equal(configured.status, 200)
  assert.equal((await configured.json()).features.hcaptcha_site_key, 'site-key')
  delete env.HCAPTCHA_SITE_KEY
  const unconfigured = await fetchWorker(new Request('https://example.com/api/health'), env)
  assert.equal(unconfigured.status, 200)
  const body = await unconfigured.json()
  assert.equal(body.features.hcaptcha_site_key, null)
  // The key is present-but-null, not omitted, so clients can fail closed.
  assert.ok('hcaptcha_site_key' in body.features)
})

test('unsafe mutation and legacy upload routes are gone', async () => {
  const env = {}
  assert.equal((await fetchWorker(new Request('https://example.com/api/reports/id', { method: 'PUT' }), env)).status, 404)
  assert.equal((await fetchWorker(new Request('https://example.com/api/photos/upload', { method: 'POST' }), env)).status, 404)
})

test('retired account and Google routes are unavailable', async () => {
  const env = createEnv()
  for (const [method, path] of [
    ['POST', '/api/auth/email/start'], ['POST', '/api/auth/email/verify'],
    ['GET', '/api/auth/google'], ['GET', '/api/auth/google/callback'],
    ['GET', '/api/auth/me'], ['POST', '/api/auth/logout'],
    ['GET', '/api/me/reports'], ['DELETE', '/api/me'],
  ]) {
    assert.equal((await fetchWorker(new Request(`https://example.com${path}`, { method }), env)).status, 404)
  }
})

test('road and information reports both require a server-verified hCaptcha token', async () => {
  const env = createEnv()
  for (const reportType of ['road', 'information']) {
    const fields = reportType === 'information' ? { report_type: reportType, category: 'water', difficulty: 0, road_geometry: null } : { category: 'bump' }
    assert.equal((await fetchWorker(reportRequest({ ...fields, hcaptcha_token: undefined }), env)).status, 400)
    assert.equal((await fetchWorker(reportRequest({ ...fields, hcaptcha_token: 'bad-token' }), env)).status, 400)
    assert.equal((await fetchWorker(reportRequest({ ...fields, hcaptcha_token: 'valid-captcha' }), env)).status, 201)
  }
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 2)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_confirmations').get().count, 2)
})

test('a bearer header or JSON payload cannot bypass hCaptcha on anonymous reports', async () => {
  const env = createEnv()
  const request = reportRequest({ hcaptcha_token: undefined })
  request.headers.set('Authorization', 'Bearer former-session')
  assert.equal((await fetchWorker(request, env)).status, 400)
  const smuggled = reportRequest({ hcaptcha_token: undefined })
  const smuggledForm = await smuggled.formData()
  smuggledForm.set('report', JSON.stringify({ ...JSON.parse(smuggledForm.get('report') as string), hcaptcha_token: 'valid-captcha' }))
  const smuggledRequest = fromCountry(new Request('https://example.com/api/reports', {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.3' }, body: smuggledForm,
  }))
  assert.equal((await fetchWorker(smuggledRequest, env)).status, 400)
  const jsonBody = {
    lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76,
    end_lat: 35.6802, end_lng: 139.7602, difficulty: 0, report_type: 'information', category: 'water',
  }
  const jsonRequest = fromCountry(new Request('https://example.com/api/reports', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.2' }, body: JSON.stringify(jsonBody),
  }))
  assert.equal((await fetchWorker(jsonRequest, env)).status, 400)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0)
})

test('missing captcha configuration and verification failures fail closed before inserts', async (t) => {
  const env = createEnv()
  delete env.HCAPTCHA_SECRET
  assert.equal((await fetchWorker(reportRequest(), env)).status, 503)
  env.HCAPTCHA_SECRET = 'hcaptcha-secret'
  delete env.HCAPTCHA_SITE_KEY
  assert.equal((await fetchWorker(reportRequest(), env)).status, 503)
  env.HCAPTCHA_SITE_KEY = 'site-key'
  t.mock.method(console, 'error', () => {})
  for (const response of [new Response('down', { status: 503 }), new Response('{invalid', { headers: { 'Content-Type': 'application/json' } })]) {
    ;(globalThis.fetch as MockedFetch).mock.mockImplementation(async () => response)
    assert.equal((await fetchWorker(reportRequest(), env)).status, 502)
  }
  ;(globalThis.fetch as MockedFetch).mock.mockImplementation(async () => { throw new Error('network down') })
  assert.equal((await fetchWorker(reportRequest(), env)).status, 502)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_confirmations').get().count, 0)
})

test('captcha tokens are length-capped without an upstream call and siteverify runs under a deadline', async (t) => {
  const env = createEnv()
  let calls = 0
  const mocked = t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return Response.json({ success: true })
  })
  // One character past the cap is rejected before any network spend.
  assert.equal((await fetchWorker(reportRequest({ hcaptcha_token: 'x'.repeat(8193) }), env)).status, 400)
  assert.equal(calls, 0)
  assert.equal((await fetchWorker(reportRequest({ hcaptcha_token: 'valid-captcha' }), env)).status, 201)
  assert.equal(calls, 1)
  const options = mocked.mock.calls[0].arguments[1] as RequestInit
  assert.ok(options.signal instanceof AbortSignal)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 1)
})

test('normal submission is returned by GET', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env, { category: 'bump' })
  const response = await fetchWorker(new Request('https://example.com/api/reports'), env)
  assert.equal(response.status, 200)
  const reports = (await response.json()).reports
  assert.deepEqual(reports.map((item: Record<string, unknown>) => item.id), [id])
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

test('account removal migration preserves published reports and related data with foreign keys enabled', () => {
  // Same TestDatabase cast as createEnv: get() is treated as always-present here.
  const database = new DatabaseSync(':memory:') as unknown as TestDatabase
  database.exec('PRAGMA foreign_keys = ON')
  const migrations = readdirSync(new URL('./migrations/', import.meta.url)).sort()
  for (const file of migrations.filter((name) => name !== '00011_remove_accounts.sql')) {
    database.exec(readFileSync(new URL(`./migrations/${file}`, import.meta.url), 'utf8'))
  }
  database.exec(`
    INSERT INTO users (id, email, display_name, created_at) VALUES ('author', 'author@example.com', 'Rider', '2026-09-01');
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ('session', 'author', '2099-01-01', '2026-09-01');
    INSERT INTO reports (id, lat, lng, start_lat, start_lng, end_lat, end_lng, difficulty, user_id, title)
      VALUES ('published', 35, 139, 35, 139, 35.001, 139.001, 3, 'author', '残す投稿');
    INSERT INTO report_confirmations (report_id, confirmer_id, created_at) VALUES ('published', 'confirmer', '2026-09-01');
    INSERT INTO report_flags (id, report_id, reason, reporter_ip) VALUES ('flag', 'published', '誤った場所', 'reporter');
    INSERT INTO report_analysis (report_id, answers_json, model, analyzed_at) VALUES ('published', '{}', 'jev', '2026-09-01');
  `)
  database.exec(readFileSync(new URL('./migrations/00011_remove_accounts.sql', import.meta.url), 'utf8'))
  assert.deepEqual(database.prepare('SELECT id, title, moderation_status FROM reports').all().map((row) => ({ ...row })), [{ id: 'published', title: '残す投稿', moderation_status: 'published' }])
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM report_confirmations').get().count, 1)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM report_flags').get().count, 1)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM report_analysis').get().count, 1)
  assert.equal(database.prepare('PRAGMA foreign_key_check').all().length, 0)
  assert.equal(database.prepare('PRAGMA table_info(reports)').all().some((column) => column.name === 'user_id'), false)
  assert.equal(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'sessions', 'auth_codes', 'auth_requests', 'oauth_states')").all().length, 0)
})

test('Jev analyzes a report after it is saved without receiving location or account data', async () => {
  const env = createEnv()
  let input!: NavAiInput
  env.AI = {
    async run(model, value) {
      assert.equal(model, 'typesafe/jev')
      input = value as NavAiInput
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
  const tasks: Promise<unknown>[] = []
  const response = await fetchWorker(reportRequest({ category: 'narrow', description: '大型トラックが多く、路肩がほとんどありません' }), env, {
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
  assert.equal(JSON.parse(stored.answers_json as string).hazard_type.choice, 'traffic')
  const reports = (await (await fetchWorker(new Request('https://example.com/api/reports'), env)).json()).reports
  assert.equal('analysis' in reports[0], false)
})

test('a Jev failure does not reject an otherwise valid report', async (t) => {
  const env = createEnv()
  env.AI = { async run() { throw new Error('unavailable') } }
  t.mock.method(console, 'error', () => {})
  const tasks: Promise<unknown>[] = []
  const response = await fetchWorker(reportRequest({ category: 'bump', description: '深い穴があります' }), env, {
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
  const response = await fetchWorker(reportRequest({ category: 'bump' }), env)
  assert.equal(response.status, 201)
  assert.equal(calls, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_analysis').get().count, 0)
})


test('unknown road reason is rejected', async () => {
  const env = createEnv()
  assert.equal((await fetchWorker(reportRequest({ category: 'surprise' }), env)).status, 400)
})

test('GET filters by map bounds and paginates with a cursor', async (t) => {
  const env = createEnv()
  const ids = []
  for (let index = 0; index < 3; index++) {
    const lat = 35.68 + index * .001
    ids.push(await createReport(t, env, { road_geometry: [[lat, 139.76], [lat + .0002, 139.7602]] }))
  }
  await createReport(t, env, { road_geometry: [[34, 139], [34.0002, 139.0002]] })
  const first = await (await fetchWorker(new Request('https://example.com/api/reports?south=35&west=139&north=36&east=140&limit=2'), env)).json()
  assert.equal(first.reports.length, 2)
  assert.ok(first.next_cursor)
  const second = await (await fetchWorker(new Request(`https://example.com/api/reports?south=35&west=139&north=36&east=140&limit=2&cursor=${encodeURIComponent(first.next_cursor)}`), env)).json()
  assert.equal(second.reports.length, 1)
  assert.equal(new Set([...first.reports, ...second.reports].map((item) => item.id)).size, 3)
  assert.equal(ids.includes(second.reports[0].id), true)
})

test('GET rejects partial map bounds', async () => {
  const env = createEnv()
  assert.equal((await fetchWorker(new Request('https://example.com/api/reports?south=35'), env)).status, 400)
})

test('sixth submission from one IP within ten minutes is rate limited', async (t) => {
  const env = createEnv()
  for (let count = 0; count < 5; count++) assert.equal((await fetchWorker(reportRequest(), env)).status, 201)
  assert.equal((await fetchWorker(reportRequest(), env)).status, 429)
})

test('parallel submissions from one IP cannot exceed five reports', async (t) => {
  const env = createEnv()
  for (let index = 0; index < 4; index++) await createReport(t, env)

  // Both requests arrive at the write after passing all earlier checks; D1 batches then commit in order.
  const batch = env.DB.batch.bind(env.DB)
  let arrived = 0
  let release: () => void
  let timer: ReturnType<typeof setTimeout>
  const ready = new Promise<void>((resolve, reject) => {
    release = () => { clearTimeout(timer); resolve() }
    timer = setTimeout(() => reject(new Error('Timed out waiting for concurrent report writes')), 5000)
  })
  let previous: Promise<unknown> = Promise.resolve()
  env.DB.batch = async (statements) => {
    if (++arrived === 2) release()
    await ready
    const result = previous.then(() => batch(statements))
    previous = result.catch(() => {})
    return result
  }

  const responses = await Promise.all([fetchWorker(reportRequest(), env), fetchWorker(reportRequest(), env)])
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 429])
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 5)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_confirmations').get().count, 5)
})

test('three independent flags remain queued without removing a published report', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  for (let index = 1; index <= 3; index++) {
    const request = new Request(`https://example.com/api/reports/${id}/flags`, {
      method: 'POST', headers: { 'CF-Connecting-IP': `203.0.113.${index}`, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ reason: '虚偽・古い情報' }),
    })
    assert.equal((await fetchWorker(request, env)).status, 201)
  }
  assert.equal(env.database.prepare('SELECT moderation_status FROM reports WHERE id = ?').get(id).moderation_status, 'published')
  const reports = await (await fetchWorker(new Request('https://example.com/api/reports'), env)).json()
  assert.ok(reports.reports.some((report: Record<string, unknown>) => report.id === id))
  const queueResponse = await fetchWorker(new Request('https://example.com/api/admin/flags', { headers: await adminHeaders(env) }), env)
  assert.equal(queueResponse.status, 200)
  const flags = (await queueResponse.json()).filter((flag: Record<string, unknown>) => flag.report_id === id)
  assert.equal(flags.length, 3)
  assert.equal(new Set(flags.map((flag: Record<string, unknown>) => flag.flag_id)).size, 3)
  assert.ok(flags.every((flag: Record<string, unknown>) => flag.moderation_status === 'published'))
  const hide = new Request(`https://example.com/api/admin/reports/${id}/moderate`, {
    method: 'POST', headers: await adminHeaders(env), body: JSON.stringify({ action: 'hide' }),
  })
  assert.equal((await fetchWorker(hide, env)).status, 200)
  assert.equal(env.database.prepare("SELECT COUNT(*) AS count FROM report_flags WHERE report_id = ? AND status = 'resolved'").get(id).count, 3)
  const after = await (await fetchWorker(new Request('https://example.com/api/reports'), env)).json()
  assert.ok(after.reports.every((report: Record<string, unknown>) => report.id !== id))
})

test('concurrent duplicate flags from one IP produce a single queued flag and a 409 loser', async (t) => {
  const env = createEnv()
  const sourceId = await createReport(t, env)
  const ip = '198.51.100.10'
  const flag = (id: string) => fetchWorker(new Request(`https://example.com/api/reports/${id}/flags`, {
    method: 'POST', headers: { 'CF-Connecting-IP': ip, 'Content-Type': 'text/plain' },
    body: JSON.stringify({ reason: '誤った場所' }),
  }), env)
  const responses = await Promise.all([flag(sourceId), flag(sourceId)])
  // Same person, same report: the UNIQUE dedupe is permanent (report-scoped
  // token), so the race always ends with one queued row and one 409.
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409])
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_flags WHERE report_id = ?').get(sourceId).count, 1)
})

test('admin can keep, hide, and delete reports', async (t) => {
  const env = createEnv()
  const ids: string[] = []
  for (let index = 0; index < 3; index++) {
    const response = await fetchWorker(reportRequest({}, `203.0.113.${index + 1}`), env)
    ids.push((await response.json()).id)
  }
  assert.equal(env.database.prepare('SELECT moderation_status FROM reports WHERE id = ?').get(ids[0]).moderation_status, 'published')
  const headers = { ...await adminHeaders(env), 'Content-Type': 'text/plain' }
  for (const [id, action] of ids.map((id, index) => [id, ['keep', 'hide', 'delete'][index]])) {
    const request = new Request(`https://example.com/api/admin/reports/${id}/moderate`, {
      method: 'POST', headers, body: JSON.stringify({ action }),
    })
    assert.equal((await fetchWorker(request, env)).status, 200)
  }
  assert.equal(env.database.prepare('SELECT moderation_status FROM reports WHERE id = ?').get(ids[0]).moderation_status, 'published')
  assert.equal(env.database.prepare('SELECT moderation_status FROM reports WHERE id = ?').get(ids[1]).moderation_status, 'hidden')
  assert.equal(env.database.prepare('SELECT id FROM reports WHERE id = ?').get(ids[2]), undefined)
  const reports = await (await fetchWorker(new Request('https://example.com/api/reports'), env)).json()
  assert.ok(reports.reports.some((report: Record<string, unknown>) => report.id === ids[0]))
  assert.ok(reports.reports.every((report: Record<string, unknown>) => report.id !== ids[1] && report.id !== ids[2]))
})

test('duplicate helpful votes from one IP count once', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env, { report_type: 'information', category: 'water', difficulty: 0, road_geometry: null })
  const vote = () => fetchWorker(new Request(`https://example.com/api/reports/${id}/helpful`, { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.1' } }), env)
  assert.equal((await (await vote()).json()).helpful_count, 1)
  assert.equal((await (await vote()).json()).helpful_count, 1)
})

test('concurrent duplicate helpful votes from one IP count once', async (t) => {
  const env = createEnv()
  const sourceId = await createReport(t, env, { report_type: 'information', category: 'water', difficulty: 0, road_geometry: null })
  const vote = (id: string) => fetchWorker(new Request(`https://example.com/api/reports/${id}/helpful`, {
    method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.11' },
  }), env)
  const responses = await Promise.all([vote(sourceId), vote(sourceId)])
  assert.equal(responses.map((response) => response.status).sort().join(','), '200,200')
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM helpful_votes WHERE report_id = ?').get(sourceId).count, 1)
  assert.equal(env.database.prepare('SELECT helpful_count FROM reports WHERE id = ?').get(sourceId).helpful_count, 1)
})

test('submissions are limited to Japanese networks', async () => {
  const env = createEnv()
  const overseas = reportRequest()
  Object.defineProperty(overseas, 'cf', { value: { country: 'US' } })
  assert.equal((await fetchWorker(overseas, env)).status, 403)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0)
})

test('two other people in Japan confirm a report', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env, {}, '203.0.113.1')
  const confirm = (ip: string, country = 'JP') => fetchWorker(fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': ip } }), country), env)
  assert.equal((await (await confirm('203.0.113.2')).json()).confirmation_count, 2)
  const result = await (await confirm('203.0.113.3')).json()
  assert.equal(result.confirmation_count, 3)
  assert.equal(result.verified, true)
  assert.equal((await confirm('203.0.113.3')).status, 409)
  assert.equal((await confirm('203.0.113.4', 'US')).status, 403)
})

test('parallel confirmations from one IP cannot exceed the confirmation cap', async (t) => {
  const env = createEnv()
  const sourceId = await createReport(t, env, {}, '203.0.113.1')
  const ip = '198.51.100.12'
  const confirm = (id: string) => fetchWorker(fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, {
    method: 'POST', headers: { 'CF-Connecting-IP': ip },
  })), env)
  const firstId = cloneReport(env, sourceId)
  assert.equal((await confirm(firstId)).status, 200)
  const confirmerId = env.database.prepare('SELECT confirmer_id FROM report_confirmations WHERE report_id = ?').get(firstId).confirmer_id
  const insert = env.database.prepare('INSERT INTO report_confirmations (report_id, confirmer_id, created_at) VALUES (?, ?, ?)')
  for (let index = 0; index < 18; index++) insert.run(cloneReport(env, sourceId), confirmerId, new Date().toISOString())

  gateConcurrentInserts(env, 'report_confirmations')
  const responses = await Promise.all([confirm(cloneReport(env, sourceId)), confirm(cloneReport(env, sourceId))])
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 429])
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_confirmations WHERE confirmer_id = ?').get(confirmerId).count, 20)
})

test('confirmations older than ten minutes do not count against the current rate cap', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-26T12:00:00.000Z') })
  const env = createEnv()
  const sourceId = await createReport(t, env, {}, '203.0.113.9')
  const confirmerId = env.database.prepare('SELECT confirmer_id FROM report_confirmations WHERE report_id = ?').get(sourceId).confirmer_id
  const expiredAt = '2026-09-26T11:49:00.000Z'
  env.database.prepare('UPDATE report_confirmations SET created_at = ? WHERE report_id = ?').run(expiredAt, sourceId)
  const oldIds = []
  for (let index = 0; index < 19; index++) {
    const id = cloneReport(env, sourceId)
    oldIds.push(id)
    env.database.prepare('INSERT INTO report_confirmations (report_id, confirmer_id, created_at) VALUES (?, ?, ?)').run(id, confirmerId, expiredAt)
  }
  const confirm = (id: string) => fetchWorker(fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.9' },
  })), env)
  assert.equal((await confirm(cloneReport(env, sourceId))).status, 200)
  for (const id of oldIds) env.database.prepare('UPDATE report_confirmations SET created_at = ? WHERE report_id = ?').run('2026-09-26T11:59:00.000Z', id)
  assert.equal((await confirm(cloneReport(env, sourceId))).status, 429)
})

test('expired confirmations are excluded from GET and POST thirty-day counts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-26T12:00:00.000Z') })
  const env = createEnv()
  const id = await createReport(t, env)
  env.database.prepare('UPDATE report_confirmations SET created_at = ? WHERE report_id = ?').run('2026-08-26T12:00:00.000Z', id)
  const getCount = async () => {
    const result = await (await fetchWorker(new Request('https://example.com/api/reports'), env)).json()
    return result.reports.find((report: Record<string, unknown>) => report.id === id)!.confirmation_count
  }
  assert.equal(await getCount(), 0)
  env.database.prepare('INSERT INTO report_confirmations (report_id, confirmer_id, created_at) VALUES (?, ?, ?)').run(id, 'other', '2026-08-28T12:00:00.000Z')
  assert.equal(await getCount(), 1)
  const confirmation = fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, {
    method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.2' },
  }))
  const response = await fetchWorker(confirmation, env)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { confirmation_count: 2, verified: false })
  assert.equal(await getCount(), 2)
})

test('missing connecting IP cannot create null confirmer identities', async (t) => {
  const env = createEnv()
  assert.equal((await fetchWorker(reportRequest({}, null), env)).status, 403)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0)
  const id = await createReport(t, env)
  const confirmation = fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, { method: 'POST' }))
  assert.equal((await fetchWorker(confirmation, env)).status, 403)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_confirmations WHERE report_id = ?').get(id).count, 1)
})

test('scheduled cleanup removes expired report identifiers', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  env.database.prepare("UPDATE reports SET created_at = '2026-09-13T00:00:00.000Z' WHERE id = ?").run(id)
  env.database.prepare("UPDATE report_confirmations SET created_at = '2026-08-13T00:00:00.000Z' WHERE report_id = ?").run(id)
  await purgeExpired(env, Date.parse('2026-09-13T00:10:00.000Z'))
  assert.equal(env.database.prepare('SELECT ip_address FROM reports WHERE id = ?').get(id).ip_address, null)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_confirmations WHERE report_id = ?').get(id).count, 0)
})

test('scheduled cleanup keeps the report-scoped vote and flag dedupe tokens', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env, { report_type: 'information', category: 'water', difficulty: 0, road_geometry: null })
  assert.equal((await fetchWorker(new Request(`https://example.com/api/reports/${id}/helpful`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env)).status, 200)
  assert.equal((await fetchWorker(new Request(`https://example.com/api/reports/${id}/flags`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.9', 'Content-Type': 'text/plain' }, body: JSON.stringify({ reason: '重複・スパム' }) }), env)).status, 201)
  await purgeExpired(env, Date.now() + 11 * 60 * 1000)
  // The purge deliberately no longer touches these columns: they hold
  // report-scoped one-way tokens (unlinkable across reports), so keeping them
  // preserves the permanent one-vote/one-flag dedupe instead of releasing the
  // author's slot every 10 minutes as the old randomized/NULL purge did.
  const vote = env.database.prepare('SELECT voter_ip FROM helpful_votes WHERE report_id = ?').get(id)
  assert.ok((vote.voter_ip as string).startsWith('v2:'), 'the vote token stays a hash, not a randomized value')
  assert.ok(env.database.prepare('SELECT reporter_ip FROM report_flags WHERE report_id = ?').get(id).reporter_ip, 'the flag token is retained')
  // The dedupe keeps holding after the purge: repeat writes are refused.
  const repeatVote = await (await fetchWorker(new Request(`https://example.com/api/reports/${id}/helpful`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env)).json()
  assert.equal(repeatVote.helpful_count, 1)
  assert.equal((await fetchWorker(new Request(`https://example.com/api/reports/${id}/flags`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.9', 'Content-Type': 'text/plain' }, body: JSON.stringify({ reason: '重複・スパム' }) }), env)).status, 409)
  assert.equal(env.database.prepare('SELECT helpful_count FROM reports WHERE id = ?').get(id).helpful_count, 1)
})

test('responses echo only configured origins and never a wildcard', async () => {
  const env = createEnv()
  const allowed = await fetchWorker(new Request('https://example.com/api/reports', { headers: { Origin: 'https://yf-1229.github.io' } }), env)
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://yf-1229.github.io')
  const foreign = await fetchWorker(new Request('https://example.com/api/reports', { headers: { Origin: 'https://evil.example' } }), env)
  assert.equal(foreign.headers.get('Access-Control-Allow-Origin'), null)
  assert.equal(foreign.headers.get('Vary'), 'Origin')
})

test('an extra allowed origin can be configured for a self-hosted deployment', async () => {
  const env = { ...createEnv(), ALLOWED_ORIGINS: 'https://cycload.example.com' }
  const response = await fetchWorker(new Request('https://example.com/api/reports', { headers: { Origin: 'https://cycload.example.com' } }), env)
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://cycload.example.com')
  const fallback = await fetchWorker(new Request('https://example.com/api/reports', { headers: { Origin: 'https://yf-1229.github.io' } }), env)
  assert.equal(fallback.headers.get('Access-Control-Allow-Origin'), null)
})

test('a report deleted mid-request answers 404 instead of 500', async (t) => {
  const env = createEnv()
  env.database.exec('PRAGMA foreign_keys = ON')
  // Create everything first: the hook below also matches the confirmation insert
  // that posting a report performs, so it must not be live yet.
  const flagged = await createReport(t, env)
  const voted = await createReport(t, env, { report_type: 'information', category: 'water', difficulty: 0, road_geometry: null })
  const confirmed = await createReport(t, env)

  // Delete the report after the existence check passes but before the insert lands.
  const prepare = env.DB.prepare.bind(env.DB)
  env.DB.prepare = (sql) => {
    const statement = prepare(sql)
    const isFlag = sql.includes('INTO report_flags ')
    const isVote = sql.includes('INTO helpful_votes ')
    const isConfirm = sql.includes('INTO report_confirmations ')
    if (!isFlag && !isVote && !isConfirm) return statement
    const bind = statement.bind.bind(statement)
    statement.bind = (...values) => {
      const bound = bind(...values)
      const run = bound.run.bind(bound)
      const reportId = isFlag ? values[1] : values[0]
      bound.run = async () => { env.database.prepare('DELETE FROM reports WHERE id = ?').run(reportId); return run() }
      return bound
    }
    return statement
  }

  const flag = new Request(`https://example.com/api/reports/${flagged}/flags`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.7', 'Content-Type': 'text/plain' }, body: JSON.stringify({ reason: '重複・スパム' }) })
  assert.equal((await fetchWorker(fromCountry(flag), env)).status, 404)

  const helpful = new Request(`https://example.com/api/reports/${voted}/helpful`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.8' } })
  assert.equal((await fetchWorker(helpful, env)).status, 404)

  const confirm = fromCountry(new Request(`https://example.com/api/reports/${confirmed}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.9' } }))
  assert.equal((await fetchWorker(confirm, env)).status, 404)
})

test('flags and helpful votes fail closed when the caller has no connecting IP', async (t) => {  const env = createEnv()
  const id = await createReport(t, env, { report_type: 'information', category: 'water', difficulty: 0, road_geometry: null })
  const flag = fromCountry(new Request(`https://example.com/api/reports/${id}/flags`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ reason: '重複・スパム' }) }))
  assert.equal((await fetchWorker(flag, env)).status, 403)
  const helpful = fromCountry(new Request(`https://example.com/api/reports/${id}/helpful`, { method: 'POST' }))
  assert.equal((await fetchWorker(helpful, env)).status, 403)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_flags').get().count, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM helpful_votes').get().count, 0)
})

test('the admin flag queue is bounded and carries the stored Jev analysis', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  const flag = new Request(`https://example.com/api/reports/${id}/flags`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.4', 'Content-Type': 'text/plain' }, body: JSON.stringify({ reason: '虚偽・古い情報' }) })
  assert.equal((await fetchWorker(fromCountry(flag), env)).status, 201)
  env.database.prepare("INSERT INTO report_analysis (report_id, answers_json, model, analyzed_at) VALUES (?, '{\"suspicious_report\":true}', 'typesafe/jev', '2026-09-13T00:00:00.000Z')").run(id)
  const response = await fetchWorker(new Request('https://example.com/api/admin/flags', { headers: await adminHeaders(env) }), env)
  const queue = await response.json()
  assert.equal(queue.length, 1)
  assert.equal(queue[0].analysis, '{"suspicious_report":true}')
  assert.equal((env.database.prepare("SELECT sql FROM sqlite_master WHERE name = 'idx_report_confirmations_created_at'").get().sql as string).includes('created_at'), true)
})

test('road geometry point limit is enforced without calling external services', async () => {
  const env = createEnv()
  const points = Array.from({ length: 501 }, () => [35.68, 139.76])
  const request = fromCountry(new Request('https://example.com/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ lat: 35.68, lng: 139.76, start_lat: 35.68, start_lng: 139.76, end_lat: 35.68, end_lng: 139.76, difficulty: 1, road_geometry: points, hcaptcha_token: 'valid-captcha' }),
  }))
  assert.equal((await fetchWorker(request, env)).status, 400)
})

test('road geometry segments longer than 1km are rejected before captcha verification', async () => {
  const env = createEnv()
  delete env.HCAPTCHA_SECRET
  const request = reportRequest({ road_geometry: [[35.68, 139.76], [35.6891, 139.76]] })
  const response = await fetchWorker(request, env)
  assert.equal(response.status, 400)
  assert.equal((globalThis.fetch as MockedFetch).mock.calls.length, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0)
})

test('road geometry segments within 1km are accepted', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env, { road_geometry: [[35.68, 139.76], [35.6889, 139.76]] })
  assert.equal(env.database.prepare('SELECT id FROM reports WHERE id = ?').get(id).id, id)
})

test('a long road built from many legal 1km steps is still rejected', async (t) => {
  const env = createEnv()
  // 500 points 1km apart passes every per-point spacing rule but claims 499km of road.
  const points = Array.from({ length: 500 }, (_, index) => [35 + index * 0.008988, 135])
  const response = await fetchWorker(reportRequest({ road_geometry: points }), env)
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error, '点と点の間隔は1km、合計距離は10km以内で指定してください')
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM reports').get().count, 0)
})

test('a road just inside the total distance cap is accepted', async (t) => {
  const env = createEnv()
  // 10 steps of 900m is 9km: legal spacing, legal total.
  const points = Array.from({ length: 11 }, (_, index) => [35 + index * 0.008086, 135])
  const id = await createReport(t, env, { road_geometry: points })
  assert.equal(env.database.prepare('SELECT id FROM reports WHERE id = ?').get(id).id, id)
})

test('a valid route request returns the upstream body verbatim with CORS', async (t) => {
  const env = createEnv()
  const upstream = '{"code":"Ok","routes":[{"geometry":{"type":"LineString","coordinates":[[139.76,35.68],[139.765,35.685]]}}],"waypoints":[]}'
  mockRouter(t, () => new Response(upstream, { headers: { 'Content-Type': 'application/json' } }))
  const response = await fetchWorker(routeRequest(ROUTE_COORDINATES, { origin: 'https://yf-1229.github.io' }), env)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Content-Type'), 'application/json')
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://yf-1229.github.io')
  assert.equal(await response.text(), upstream)
})

function denseRoadPoints(count: number): string {
  return Array.from({ length: count }, (_, index) => `${(139.7 + index * 0.00001).toFixed(6)},${(35.68 + index * 0.00001).toFixed(6)}`).join(';')
}

test('a dense road report is routed upstream instead of rejected', async (t) => {
  const env = createEnv()
  const calls = mockRouter(t, () => Response.json(okRoute))
  // A road report is bounded by 1km spacing and 10km of total path, not by point
  // count, so a user tracing a short stretch can send the full 500. Rejecting it
  // here would throw away the real geometry of exactly those reports.
  const response = await fetchWorker(routeRequest(denseRoadPoints(500)), env)
  assert.equal(response.status, 200)
  const coordinates = new URL(calls[0]).pathname.split('/driving/')[1]
  assert.equal(coordinates.split(';').length, 500)
  // The route planner's own 50-waypoint cap stays comfortably legal.
  assert.equal((await fetchWorker(routeRequest(denseRoadPoints(50)), env)).status, 200)
  assert.equal((await fetchWorker(routeRequest(denseRoadPoints(501)), env)).status, 400)
})

test('the upstream URL carries normalized coordinates and the full-geometry query', async (t) => {
  const env = createEnv()
  const calls = mockRouter(t, () => Response.json(okRoute))
  assert.equal((await fetchWorker(routeRequest(' 139.76000000 , 35.680000000 ;139.765,35.685 '), env)).status, 200)
  assert.equal(calls[0], 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/139.76,35.68;139.765,35.685?overview=full&geometries=geojson&steps=false')
})

test('a configured ROUTER_URL replaces the public router without a code change', async (t) => {
  const env = { ...createEnv(), ROUTER_URL: 'https://osrm.internal.example/routed-bike/' }
  const calls = mockRouter(t, () => Response.json(okRoute))
  assert.equal((await fetchWorker(routeRequest(), env)).status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0], 'https://osrm.internal.example/routed-bike/route/v1/driving/139.76,35.68;139.765,35.685?overview=full&geometries=geojson&steps=false')
})

test('alternatives and steps are forwarded opt-in without changing the default URL', async (t) => {
  const env = createEnv()
  const calls = mockRouter(t, () => Response.json(okRoute))
  const url = new URL('https://example.com/api/route')
  url.searchParams.set('coordinates', ROUTE_COORDINATES)
  url.searchParams.set('alternatives', 'true')
  url.searchParams.set('steps', 'true')
  const request = new Request(url, { headers: { 'CF-Connecting-IP': '203.0.113.20' } })
  assert.equal((await fetchWorker(request, env)).status, 200)
  assert.equal(calls[0], 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/139.76,35.68;139.765,35.685?overview=full&geometries=geojson&steps=true&alternatives=true')
})

test('invalid alternatives and steps values are rejected before the router', async (t) => {
  const env = createEnv()
  const calls = mockRouter(t, () => Response.json(okRoute))
  for (const [alternatives, steps] of [['yes', null], ['3', null], [null, 'maybe'], [null, '2x']]) {
    const url = new URL('https://example.com/api/route')
    url.searchParams.set('coordinates', ROUTE_COORDINATES)
    if (alternatives != null) url.searchParams.set('alternatives', alternatives)
    if (steps != null) url.searchParams.set('steps', steps)
    const response = await fetchWorker(new Request(url, { headers: { 'CF-Connecting-IP': '203.0.113.20' } }), env)
    assert.equal(response.status, 400)
  }
  assert.equal(calls.length, 0)
})

test('unusable coordinates are rejected before the shared router is contacted', async (t) => {
  const env = createEnv()
  const calls = mockRouter(t, () => Response.json(okRoute))
  const overCap = denseRoadPoints(501)
  for (const coordinates of [
    null,
    '',
    '139.76,35.68',
    '139.76,35.68;139.765',
    '139.76,35.68;139.765,35.685,1',
    '139.76,95;139.765,35.685',
    '139.76,35.68;181,35.685',
    '139.76,35.68;;139.765,35.685',
    '139.76,35.68;139.765,',
    'abc,def;139.765,35.685',
    '139.76,35.68;1e999,35.685',
    '139.76,35.68;Infinity,35.685',
    overCap,
    'a'.repeat(12001),
  ]) {
    const response = await fetchWorker(routeRequest(coordinates), env)
    assert.equal(response.status, 400, `expected 400 for ${String(coordinates).slice(0, 40)}`)
  }
  assert.equal(calls.length, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM rate_buckets').get().count, 0)
})

async function routeUntilRateLimited(t: TestContext, env: TestEnv, ip: string): Promise<number> {
  let accepted = 0
  for (let attempt = 0; attempt < 200; attempt++) {
    const response = await fetchWorker(routeRequest(ROUTE_COORDINATES, { ip }), env)
    if (response.status === 429) return accepted
    assert.equal(response.status, 200)
    accepted++
  }
  assert.fail('the per-minute route cap was never reached')
}

test('the per-minute route cap throttles one IP and leaves other IPs alone', async (t) => {
  const env = createEnv()
  mockRouter(t, () => Response.json(okRoute))
  const accepted = await routeUntilRateLimited(t, env, '203.0.113.40')
  assert.ok(accepted > 0, 'the cap must not reject the very first request')
  // The cap is enforced by the guarded upsert, so exactly the accepted calls are counted.
  assert.equal(env.database.prepare('SELECT COALESCE(SUM(count), 0) AS total FROM rate_buckets').get().total, accepted)
  assert.equal((await fetchWorker(routeRequest(ROUTE_COORDINATES, { ip: '203.0.113.40' }), env)).status, 429)
  assert.equal((await fetchWorker(routeRequest(ROUTE_COORDINATES, { ip: '203.0.113.41' }), env)).status, 200)
})

test('route requests older than the window stop counting against the cap', async (t) => {
  const env = createEnv()
  mockRouter(t, () => Response.json(okRoute))
  await routeUntilRateLimited(t, env, '203.0.113.42')
  assert.equal((await fetchWorker(routeRequest(ROUTE_COORDINATES, { ip: '203.0.113.42' }), env)).status, 429)
  const stale = Date.now() - 2 * 60 * 1000
  env.database.prepare('UPDATE rate_buckets SET bucket_start = ?').run(stale)
  assert.equal((await fetchWorker(routeRequest(ROUTE_COORDINATES, { ip: '203.0.113.42' }), env)).status, 200)
})

test('parallel route requests cannot both slip past the cap', async (t) => {
  const env = createEnv()
  mockRouter(t, () => Response.json(okRoute))
  await routeUntilRateLimited(t, env, '203.0.113.43')
  // One count short of the cap, so the two racing requests are the only ones that
  // can fit: the loser has to be rejected by the statement itself.
  env.database.prepare('UPDATE rate_buckets SET count = count - 1').run()
  gateConcurrentInserts(env, 'rate_buckets')
  const responses = await Promise.all([
    fetchWorker(routeRequest(ROUTE_COORDINATES, { ip: '203.0.113.43' }), env),
    fetchWorker(routeRequest(ROUTE_COORDINATES, { ip: '203.0.113.43' }), env),
  ])
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 429])
})

test('a router failure is reported as a bad gateway, not a server error', async (t) => {
  const env = createEnv()
  t.mock.method(console, 'error', () => {})
  for (const respond of [
    () => { throw new Error('network down') },
    () => new Response('<html>502 Bad Gateway</html>', { status: 502 }),
    () => new Response('not json', { status: 200 }),
  ]) {
    mockRouter(t, respond)
    const response = await fetchWorker(routeRequest(), env)
    assert.equal(response.status, 502)
    assert.equal((await response.json()).error, 'ルート検索サービスに接続できません')
  }
})
test('an upstream 429 is returned as a rate limit with Retry-After and logged status', async (t) => {
  const env = createEnv()
  let logged!: Record<string, unknown>
  t.mock.method(console, 'error', (line: string) => { logged = JSON.parse(line) })
  mockRouter(t, () => new Response('rate limited', { status: 429 }))
  const response = await fetchWorker(routeRequest(), env)
  assert.equal(response.status, 429)
  assert.equal((await response.json()).error, 'ルート検索回数が多すぎます。しばらく待ってください')
  assert.equal(response.headers.get('Retry-After'), '1')
  assert.equal(logged.upstreamStatus, 429)
})

test('upstream 400 and 500 responses remain bad gateways and log their status', async (t) => {
  const env = createEnv()
  const logged: Array<Record<string, unknown>> = []
  t.mock.method(console, 'error', (line: string) => { logged.push(JSON.parse(line)) })
  for (const status of [400, 500]) {
    mockRouter(t, () => new Response('upstream error', { status }))
    const response = await fetchWorker(routeRequest(), env)
    assert.equal(response.status, 502)
    assert.equal((await response.json()).error, 'ルート検索サービスに接続できません')
  }
  assert.deepEqual(logged.map(({ upstreamStatus }) => upstreamStatus), [400, 500])
})

test('the outgoing route request carries the application User-Agent', async (t) => {
  const env = createEnv()
  let userAgent: string | null = null
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    userAgent = new Headers(options.headers as HeadersInit).get('User-Agent')
    return Response.json(okRoute)
  })
  assert.equal((await fetchWorker(routeRequest(), env)).status, 200)
  assert.equal(userAgent, 'cycload/1.0 (+https://yf-1229.github.io/cycload/)')
})

test('the route proxy fails closed without an IP hash secret', async (t) => {
  const env = createEnv()
  delete env.IP_HASH_SECRET
  const calls = mockRouter(t, () => Response.json(okRoute))
  assert.equal((await fetchWorker(routeRequest(), env)).status, 503)
  assert.equal(calls.length, 0)
  // Validation errors still answer 400 without needing the secret.
  assert.equal((await fetchWorker(routeRequest('139.76'), env)).status, 400)
})

test('scheduled cleanup removes expired rate buckets and legacy counter rows', async (t) => {
  const env = createEnv()
  mockRouter(t, () => Response.json(okRoute))
  assert.equal((await fetchWorker(routeRequest(ROUTE_COORDINATES, { ip: '203.0.113.44' }), env)).status, 200)
  assert.equal((await fetchWorker(routeRequest(ROUTE_COORDINATES, { ip: '203.0.113.45' }), env)).status, 200)
  const purgeNow = Date.parse('2026-09-13T00:10:00.000Z')
  // Age one of the two fresh minute buckets beyond the 10-minute retention.
  env.database.prepare('UPDATE rate_buckets SET bucket_start = ? WHERE identifier = (SELECT identifier FROM rate_buckets ORDER BY bucket_start DESC LIMIT 1)')
    .run(purgeNow - 11 * 60 * 1000)
  // Day-scope buckets (':day' suffix, 1h buckets) keep the 25h retention.
  env.database.prepare('INSERT INTO rate_buckets (identifier, bucket_start, count) VALUES (?, ?, ?)').run('v2:aa:day', purgeNow - 20 * 60 * 60 * 1000, 7)
  env.database.prepare('INSERT INTO rate_buckets (identifier, bucket_start, count) VALUES (?, ?, ?)').run('v2:bb:day', purgeNow - 26 * 60 * 60 * 1000, 3)
  // Legacy counter rows written before 00020 are still drained by the cron.
  env.database.prepare('INSERT INTO route_requests (identifier, created_at) VALUES (?, ?)').run('v2:legacy-old', new Date(purgeNow - 11 * 60 * 1000).toISOString())
  env.database.prepare('INSERT INTO route_requests (identifier, created_at) VALUES (?, ?)').run('v2:legacy-new', new Date(purgeNow - 60 * 1000).toISOString())
  await purgeExpired(env, purgeNow)
  const buckets = env.database.prepare('SELECT identifier, count FROM rate_buckets ORDER BY identifier').all()
  const dayRows = buckets.filter((row) => String(row.identifier).endsWith(':day'))
  const minuteRows = buckets.filter((row) => !String(row.identifier).endsWith(':day'))
  assert.deepEqual(dayRows.map((row) => [row.identifier, row.count]), [['v2:aa:day', 7]], 'only the day bucket inside the 25h retention survives')
  assert.equal(minuteRows.length, 1, 'the aged minute bucket is purged, the fresh one survives')
  assert.equal(minuteRows[0].count, 1)
  const legacy = env.database.prepare('SELECT identifier FROM route_requests ORDER BY identifier').all()
  assert.deepEqual(legacy.map((row) => row.identifier), ['v2:legacy-new'])
})

const OVERPASS_ELEMENTS = {
  elements: [{ type: 'way', id: 1, tags: { highway: 'cycleway' }, geometry: [{ lat: 35.68, lon: 139.76 }, { lat: 35.681, lon: 139.761 }] }],
}

function bikeInfraRequest(params: Record<string, string | null> = {}, ip: string | null = '203.0.113.60'): Request {
  const url = new URL('https://example.com/api/bike-infra')
  for (const [key, value] of Object.entries({ south: '35.68', west: '139.76', north: '35.7', east: '139.78', ...params })) {
    if (value != null) url.searchParams.set(key, value)
  }
  return new Request(url, { headers: ip ? { 'CF-Connecting-IP': ip } : {} })
}

function seedBikeInfra(env: TestEnv, { id = 'geo-1', kind = 'lane', name = '参照テスト', source = 'osm', observedAt = '2026-11-01', expiresAt, coordinates = [[139.76, 35.68], [139.761, 35.681]] }: {
  id?: string
  kind?: string
  name?: string
  source?: string
  observedAt?: string
  expiresAt?: string
  coordinates?: number[][]
} = {}): void {
  const lngs = coordinates.map((pair) => pair[0])
  const lats = coordinates.map((pair) => pair[1])
  const geometry = JSON.stringify({
    type: 'LineString',
    coordinates,
    bbox: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)],
  })
  env.database.prepare('INSERT INTO bike_infra (id, kind, name, geometry, source, observed_at, expires_at, min_lat, min_lng, max_lat, max_lng) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, kind, name, geometry, source, observedAt, expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      Math.min(...lats), Math.min(...lngs), Math.max(...lats), Math.max(...lngs))
}

test('bike-infra rejects bad bounds before contacting Overpass', async (t) => {
  const env = createEnv()
  const calls = mockRouter(t, () => Response.json(OVERPASS_ELEMENTS))
  for (const params of [
    { south: null },
    { south: 'abc', west: '139.76', north: '35.7', east: '139.78' },
    { south: '35.7', west: '139.76', north: '35.68', east: '139.78' },
    { south: '35', west: '139', north: '36', east: '140' },
    { south: '-91', west: '139.76', north: '35.7', east: '139.78' },
  ] as Array<Record<string, string | null>>) {
    const response = await fetchWorker(bikeInfraRequest(params), env)
    assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(params)}`)
  }
  assert.equal(calls.length, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM rate_buckets').get().count, 0)
})

test('bike-infra proxies the upstream body verbatim with a User-Agent', async (t) => {
  const env = createEnv()
  let userAgent: string | null = null
  let upstreamBody!: string
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    userAgent = new Headers(options.headers as HeadersInit).get('User-Agent')
    upstreamBody = String(options.body)
    return Response.json(OVERPASS_ELEMENTS)
  })
  const response = await fetchWorker(bikeInfraRequest(), env)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), OVERPASS_ELEMENTS)
  assert.equal(userAgent, 'cycload/1.0 (+https://yf-1229.github.io/cycload/)')
  assert.match(upstreamBody, /highway/)
})

test('bike-infra downgrades full detail on wide bounds instead of running it', async (t) => {
  const env = createEnv()
  let upstreamBody!: string
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    upstreamBody = String(options.body)
    return Response.json(OVERPASS_ELEMENTS)
  })
  const response = await fetchWorker(bikeInfraRequest({ south: '35.65', west: '139.73', north: '35.71', east: '139.79', detail: 'full' }), env)
  assert.equal(response.status, 200)
  assert.doesNotMatch(upstreamBody, /bicycle_road/)
})

test('bike-infra tries the next mirror after a failure', async (t) => {
  const env = createEnv()
  const requested: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    requested.push(String(url))
    if (requested.length === 1) return new Response('{}', { status: 500 })
    return Response.json(OVERPASS_ELEMENTS)
  })
  const response = await fetchWorker(bikeInfraRequest(), env)
  assert.equal(response.status, 200)
  assert.equal(requested.length, 2)
})

test('bike-infra reports upstream outage as a bad gateway', async (t) => {
  const env = createEnv()
  mockRouter(t, () => new Response('{}', { status: 500 }))
  const response = await fetchWorker(bikeInfraRequest(), env)
  assert.equal(response.status, 502)
  assert.match((await response.json()).error, /接続できません/)
})

test('bike-infra fails closed without an IP hash secret', async (t) => {
  const env = createEnv()
  delete env.IP_HASH_SECRET
  const calls = mockRouter(t, () => Response.json(OVERPASS_ELEMENTS))
  assert.equal((await fetchWorker(bikeInfraRequest(), env)).status, 503)
  assert.equal(calls.length, 0)
})

test('bike-infra serves unexpired D1 rows without contacting Overpass', async (t) => {
  const env = createEnv()
  seedBikeInfra(env, { id: 'geo-1', kind: 'lane', name: '青山通り', source: 'osm' })
  const response = await fetchWorker(bikeInfraRequest(), env)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.source, 'd1')
  assert.equal(body.routes.length, 1)
  assert.equal(body.routes[0].id, 'geo-1')
  assert.equal(body.routes[0].kind, 'lane')
  assert.equal(body.routes[0].source, 'osm')
  assert.deepEqual(body.routes[0].points, [[35.68, 139.76], [35.681, 139.761]])
})

test('bike-infra falls back to Overpass when D1 holds only expired rows', async (t) => {
  const env = createEnv()
  seedBikeInfra(env, { expiresAt: '2026-01-01T00:00:00.000Z' })
  const calls = mockRouter(t, () => Response.json(OVERPASS_ELEMENTS))
  const response = await fetchWorker(bikeInfraRequest(), env)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), OVERPASS_ELEMENTS)
  assert.equal(calls.length, 1)
})

test('bike-infra falls back to Overpass when the D1 read fails', async (t) => {
  const env = createEnv()
  const db = env.DB
  env.DB = {
    prepare(sql) {
      if (sql.includes('FROM bike_infra')) throw new Error('D1 unavailable')
      return db.prepare(sql)
    },
    batch: (statements) => db.batch(statements),
  }
  const calls = mockRouter(t, () => Response.json(OVERPASS_ELEMENTS))
  const response = await fetchWorker(bikeInfraRequest(), env)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), OVERPASS_ELEMENTS)
  assert.equal(calls.length, 1)
})

test('bike-infra standard detail omits the full-only kinds D1 also stores', async (t) => {
  const env = createEnv()
  seedBikeInfra(env, { id: 'geo-lane', kind: 'lane' })
  seedBikeInfra(env, { id: 'geo-path', kind: 'shared_path' })
  const standard = await (await fetchWorker(bikeInfraRequest(), env)).json()
  assert.deepEqual(standard.routes.map((route: Record<string, unknown>) => route.id), ['geo-lane'])
  const full = await (await fetchWorker(bikeInfraRequest({ detail: 'full' }), env)).json()
  assert.deepEqual(full.routes.map((route: Record<string, unknown>) => route.id).sort(), ['geo-lane', 'geo-path'])
})

test('bike-infra skips D1 rows outside the viewport and malformed geometry', async (t) => {
  const env = createEnv()
  seedBikeInfra(env, { id: 'geo-far', coordinates: [[139.9, 35.9], [139.901, 35.901]] })
  env.database.prepare(`INSERT INTO bike_infra (id, kind, geometry, source, observed_at, expires_at)
    VALUES ('geo-broken', 'lane', 'not json', 'osm', '2026-11-01', '2099-01-01T00:00:00.000Z')`).run()
  seedBikeInfra(env, { id: 'geo-near' })
  const body = await (await fetchWorker(bikeInfraRequest(), env)).json()
  assert.deepEqual(body.routes.map((route: Record<string, unknown>) => route.id), ['geo-near'])
})

test('bike-infra reports truncation instead of silently dropping lines at the cap', async (t) => {
  const env = createEnv()
  const insert = env.database.prepare(`INSERT INTO bike_infra
    (id, kind, geometry, source, observed_at, expires_at, min_lat, min_lng, max_lat, max_lng)
    VALUES (?, 'lane', ?, 'osm', '2026-11-01', '2099-01-01T00:00:00.000Z', 35.68, 139.76, 35.681, 139.761)`)
  const geometry = JSON.stringify({ type: 'LineString', coordinates: [[139.76, 35.68], [139.761, 35.681]] })
  env.database.exec('BEGIN')
  for (let index = 0; index <= 2000; index += 1) insert.run(`geo-${String(index).padStart(5, '0')}`, geometry)
  env.database.exec('COMMIT')
  const body = await (await fetchWorker(bikeInfraRequest(), env)).json()
  assert.equal(body.routes.length, 2000)
  assert.equal(body.truncated, true)
})

// The whole point of migration 00016 is that a nationwide table stops being a
// full scan per viewport. Pin the plan to the index, or the next query tweak
// silently reintroduces one.
test('bike-infra viewport query is served by idx_bike_infra_bbox', () => {
  const env = createEnv()
  const plan = env.database.prepare(`
    EXPLAIN QUERY PLAN
    SELECT id, kind, name, geometry, source FROM bike_infra
    WHERE expires_at > ?
      AND min_lat <= ? AND max_lat >= ?
      AND min_lng <= ? AND max_lng >= ?
      AND (? = 'full' OR kind NOT IN ('shared_path', 'bicycle_road'))
    LIMIT ?
  `).all('2026-11-23T00:00:00.000Z', 35.7, 35.68, 139.78, 139.76, 'standard', 2001)
  assert.match(plan.map((row) => row.detail).join(' | '), /USING INDEX idx_bike_infra_bbox/)
})

test('the cron deletes expired reference rows and keeps live ones', async () => {
  const env = createEnv()
  seedBikeInfra(env, { id: 'geo-old', expiresAt: '2026-11-01T00:00:00.000Z' })
  seedBikeInfra(env, { id: 'geo-live', expiresAt: '2027-01-01T00:00:00.000Z' })
  await purgeExpired(env, Date.parse('2026-11-23T00:00:00.000Z'))
  const ids = env.database.prepare('SELECT id FROM bike_infra ORDER BY id').all().map((row) => row.id)
  assert.deepEqual(ids, ['geo-live'])
})

test('an unexpected failure answers JSON 500 with CORS instead of throwing again', async (t) => {
  // D1 being unavailable is the realistic trigger. The outer catch is the last
  // line of defence: it used to call a `json` that was not in its scope, so the
  // handler error became a second one and the browser saw no CORS headers at all.
  t.mock.method(console, 'error', () => {})
  const env = { ...createEnv(), DB: { prepare() { throw new Error('D1 unavailable') } } }
  const request = new Request('https://example.com/api/reports?south=35.68&west=139.76&north=35.7&east=139.78', {
    headers: { Origin: 'https://yf-1229.github.io' },
  })
  const response = await fetchWorker(request, env)
  assert.equal(response.status, 500)
  assert.equal(response.headers.get('Content-Type'), 'application/json')
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://yf-1229.github.io')
  assert.equal((await response.json()).error, 'サーバー内部でエラーが発生しました')
})

// ---------------------------------------------------------------------------
// POST /api/nav/route — Android navigation route calculation (design spec §9)
// ---------------------------------------------------------------------------

const NAV_FROM = [35.68, 139.76]
const NAV_TO = [35.69, 139.77]

function navRequest(overrides: Record<string, unknown> = {}, { ip = '203.0.113.60', origin, router }: { ip?: string; origin?: string; router?: string } = {}): Request {
  const body = { from: NAV_FROM, to: NAV_TO, ...overrides }
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip }
  if (origin) headers.Origin = origin
  const url = new URL('https://example.com/api/nav/route')
  if (router) url.searchParams.set('router', router)
  return new Request(url, { method: 'POST', headers, body: JSON.stringify(body) })
}

// The shared beforeEach mock asserts every fetch is the hCaptcha call, so every
// nav test re-mocks fetch for its own length, like mockRouter does for /api/route.
// The nav assertions read straight into the parsed request body, and
// JSON.parse is any by definition, hence the any-typed body field here.
interface NavCall {
  url: string
  body: any
  headers: Record<string, string>
}

function mockGraphHopper(t: TestContext, respond: RouterRespond, { token }: { token?: string } = {}): { calls: NavCall[]; env: { token?: string } } {
  const calls: NavCall[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(options.body as string), headers: options.headers as Record<string, string> })
    return respond(String(url), options)
  })
  return { calls, env: { token } }
}

const okNavPath = {
  distance: 3000,
  time: 720000,
  points: { type: 'LineString', coordinates: [[139.76, 35.68], [139.77, 35.69]] },
  instructions: [{ distance: 3000, sign: 2, street_name: 'R246' }],
}

function navEnv(token?: string): TestEnv {
  // The GraphHopper tests pin the old engine explicitly; OSRM is the default
  // now, and the new OSRM tests below exercise that path.
  const env: TestEnv = { ...createEnv(), NAV_ROUTER_MODE: 'graphhopper', NAV_ROUTER_URL: 'https://graphhopper.internal.example/' }
  if (token) env.NAV_ROUTER_TOKEN = token
  return env
}

// The nav handler identifies a client by the purpose-separated HMAC of
// `v2:nav\0<quota address>` (anonymizeIp; IPv4 passes quotaAddressKey
// unchanged). Recomputing it for a test IP lets the test pick that IP's bucket
// rows by exact identifier instead of guessing "the non-day row", which breaks
// as soon as an earlier request in the same test left its own buckets behind.
async function navClientId(env: TestEnv, ip: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.IP_HASH_SECRET as string),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`v2:nav\0${ip}`))
  return `v2:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

test('nav route requests apply report penalties from D1 and answer the path verbatim', async (t) => {
  const env = navEnv('router-token')
  // A road report (避けたい) that sits inside the from→to box; one report, so
  // the submitter's own automatic confirmation is all it has.
  const firstId = await createReport(t, env, { lat: 35.685, lng: 139.765, start_lat: 35.685, start_lng: 139.765, end_lat: 35.6851, end_lng: 139.7651, difficulty: 2, road_geometry: [[35.685, 139.765], [35.6851, 139.7651]] })
  // 快適 must never cost an area slot, and an information report is never a penalty.
  const secondId = await createReport(t, env, { lat: 35.688, lng: 139.768, start_lat: 35.688, start_lng: 139.768, end_lat: 35.6881, end_lng: 139.7681, difficulty: 0, road_geometry: [[35.688, 139.768], [35.6881, 139.7681]] })
  const thirdId = await createReport(t, env, { lat: 35.686, lng: 139.766, start_lat: 35.686, start_lng: 139.766, end_lat: 35.6861, end_lng: 139.7661, difficulty: 1, report_type: 'information', category: 'water', road_geometry: null })
  const { calls } = mockGraphHopper(t, () => Response.json({ paths: [okNavPath] }))
  const response = await fetchWorker(navRequest({ personal_avoid: [{ points: [[35.682, 139.762], [35.6821, 139.7621]], mode: 'block' }] }), env)
  assert.equal(response.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://graphhopper.internal.example/route')
  assert.equal(calls[0].headers.Authorization, 'Bearer router-token')
  assert.equal(calls[0].headers['User-Agent'], 'cycload/1.0 (+https://yf-1229.github.io/cycload/)')
  const body = calls[0].body
  assert.deepEqual(body.points, [[139.76, 35.68], [139.77, 35.69]])
  assert.equal(body.profile, 'bike')
  assert.equal(body['ch.disable'], true)
  assert.equal(body.points_encoded, false)
  assert.equal(body.instructions, true)
  const conditions = body.custom_model.priority.map((rule: { if: string }) => rule.if)
  assert.ok(conditions.includes('in_avoid0'))
  assert.ok(conditions.includes('smoothness == BAD || smoothness == VERY_BAD || smoothness == IMPASSABLE'))
  // Only the 避けたい road report became a report area, at its softened factor.
  assert.ok(conditions.includes('in_report0'))
  assert.equal(conditions.filter((condition: string) => condition.startsWith('in_report')).length, 1)
  const reportRule = body.custom_model.priority.find((rule: { if: string }) => rule.if === 'in_report0')
  assert.equal(reportRule.multiply_by, String(1 - 0.65 * 0.6))
  const ring = body.custom_model.areas.features.find((feature: { id: string; geometry: { coordinates: number[][][] } }) => feature.id === 'report0').geometry.coordinates[0]
  assert.deepEqual(ring[0], ring.at(-1), 'the report area must be a closed ring')
  const blockRule = body.custom_model.priority.find((rule: { if: string }) => rule.if === 'in_avoid0')
  assert.equal(blockRule.multiply_by, '0')
  const json = await response.json()
  assert.deepEqual(json.applied_report_ids, [firstId])
  assert.equal(json.distance, 3000)
  assert.ok(!JSON.stringify(json).includes(secondId))
  assert.ok(!JSON.stringify(json).includes(thirdId))
})

test('invalid nav requests are rejected before any upstream call', async (t) => {
  const env = navEnv()
  const { calls } = mockGraphHopper(t, () => Response.json({ paths: [okNavPath] }))
  const cases = [
    { from: undefined },
    { to: undefined },
    { from: 'here', to: NAV_TO },
    { from: [35.68], to: NAV_TO },
    { from: [91, 139.76], to: NAV_TO },
    { from: [35.68, 181], to: NAV_TO },
    { from: NAV_TO, to: NAV_TO },
    { from: [35.68, 139.76], to: [36.7, 139.76] },
    { profile: 'car' },
    { personal_avoid: [{ points: [[35.68, 139.76]], mode: 'avoid' }] },
    { personal_avoid: [{ points: [[35.68, 139.76], [35.681, 139.761]], mode: 'block' }, 'not-an-avoid' ] },
    { personal_avoid: [{ points: [[35.68, 139.76], [35.681, 139.761]], mode: 'maybe' }] },
    { personal_avoid: [{ points: Array.from({ length: 21 }, (_, index) => [35.68 + index * 0.0001, 139.76]), mode: 'avoid' }] },
    { personal_avoid: [{ points: [[35.68, 139.76], ['x', 139.761]], mode: 'avoid' }] },
    { personal_avoid: 'none' },
  ]
  for (const overrides of cases) {
    const response = await fetchWorker(navRequest(overrides), env)
    assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(overrides).slice(0, 60)}`)
  }
  assert.equal(calls.length, 0)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM rate_buckets').get().count, 0)
})

test('personal avoid lists are capped at 100 sections', async (t) => {
  const env = navEnv()
  mockGraphHopper(t, () => Response.json({ paths: [okNavPath] }))
  const points = (lat: number) => [[lat, 139.70], [lat + 0.0001, 139.7001]]
  const hundred = Array.from({ length: 100 }, (_, index) => ({ points: points(34 + index * 0.001), mode: 'avoid' }))
  assert.equal((await fetchWorker(navRequest({ personal_avoid: hundred }), env)).status, 200)
  const tooMany = [...hundred, { points: points(35.6), mode: 'avoid' }]
  assert.equal((await fetchWorker(navRequest({ personal_avoid: tooMany }), { ip: '203.0.113.61' })).status, 400)
})

test('nav requests are throttled per minute and per day', async (t) => {
  const env = navEnv()
  mockGraphHopper(t, () => Response.json({ paths: [okNavPath] }))
  const ip = '203.0.113.62'
  let minuteAccepted = 0
  for (let attempt = 0; attempt < 200; attempt++) {
    const response = await fetchWorker(navRequest({}, { ip }), env)
    if (response.status === 429) break
    assert.equal(response.status, 200)
    minuteAccepted++
  }
  assert.ok(minuteAccepted > 0 && minuteAccepted <= 90)
  assert.equal((await fetchWorker(navRequest({}, { ip }), env)).status, 429)
  assert.equal((await fetchWorker(navRequest({}, { ip: '203.0.113.63' }), env)).status, 200)

  // The daily cap lives in rate_buckets under the ':day' scope (1h buckets),
  // separate from the minute bucket because the cron purges minute buckets
  // every 10 minutes. Seeding a full day directly: the day row must sit under
  // the throttled IP's own HMAC plus ':day'. The identifier is recomputed from
  // dailyIp itself — reading "the non-day row" out of the table would pick up
  // the minute bucket that the earlier 203.0.113.62 requests left behind.
  const dailyIp = '203.0.113.64'
  assert.equal((await fetchWorker(navRequest({}, { ip: dailyIp }), env)).status, 200)
  const identifier = await navClientId(env, dailyIp)
  assert.ok(
    env.database.prepare('SELECT count FROM rate_buckets WHERE identifier = ?').get(identifier),
    'the request above must have charged dailyIp minute bucket under its own HMAC',
  )
  const dayBucket = Math.floor(Date.now() / (60 * 60 * 1000)) * (60 * 60 * 1000)
  // The first request already charged the current day bucket, so upsert.
  env.database.prepare('INSERT INTO rate_buckets (identifier, bucket_start, count) VALUES (?, ?, 3000) ON CONFLICT (bucket_start, identifier) DO UPDATE SET count = 3000')
    .run(`${identifier}:day`, dayBucket)
  const dailyLimited = await fetchWorker(navRequest({}, { ip: dailyIp }), env)
  assert.equal(dailyLimited.status, 429)
  assert.equal(dailyLimited.headers.get('Retry-After'), '1')
  assert.match((await dailyLimited.json()).error, /回数が多すぎます/)
})

test('via points route the navigation through the drawn route', async (t) => {
  const env = navEnv()
  const { calls } = mockGraphHopper(t, () => Response.json({ paths: [okNavPath] }))
  const response = await fetchWorker(navRequest({ vias: [[35.684, 139.768], [35.686, 139.766]] }), env)
  assert.equal(response.status, 200)
  assert.deepEqual(calls[0].body.points, [[139.76, 35.68], [139.768, 35.684], [139.766, 35.686], [139.77, 35.69]])

  const overCap = Array.from({ length: 49 }, (_, index) => [35.1 + index * 0.001, 139.76])
  assert.equal((await fetchWorker(navRequest({ vias: overCap }), { ip: '203.0.113.65' })).status, 400)
  assert.equal((await fetchWorker(navRequest({ vias: [[35.684]] }), { ip: '203.0.113.66' })).status, 400)
  assert.equal((await fetchWorker(navRequest({ vias: [[91, 139.7]] }), { ip: '203.0.113.67' })).status, 400)
  assert.equal((await fetchWorker(navRequest({ vias: 'around' }), { ip: '203.0.113.68' })).status, 400)
})

test('nav upstream auth failures, 5xx and timeouts answer 503 with Retry-After and never leak coordinates', async (t) => {
  // Every branch but a GraphHopper 429 is one outcome for the rider: the
  // service is unavailable, keep the loaded route, retry on the app's 15s
  // cadence (§6.3). The upstream body is never echoed back — it can carry the
  // coordinates — and the log line carries neither URL nor body.
  const env = navEnv()
  const logged: Array<Record<string, unknown>> = []
  t.mock.method(console, 'error', (line: string) => logged.push(JSON.parse(line)))
  const timeout = () => {
    const error = new Error('The operation was aborted due to timeout')
    error.name = 'TimeoutError'
    throw error
  }
  for (const respond of [
    () => { throw new Error('network down') },
    timeout,
    () => new Response('missing bearer token', { status: 401 }),
    () => new Response('upstream error', { status: 500 }),
    () => new Response('not json', { status: 200 }),
    () => Response.json({ paths: [] }),
  ]) {
    mockGraphHopper(t, respond)
    const response = await fetchWorker(navRequest(), env)
    assert.equal(response.status, 503)
    assert.equal(response.headers.get('Retry-After'), '15')
    assert.equal((await response.json()).error, 'ナビゲーション経路検索サービスに接続できません')
  }
  for (const entry of logged) {
    assert.deepEqual(Object.keys(entry).sort(), ['error_name', 'message', 'upstreamStatus'])
  }
})

test('an upstream nav 429 is returned as a rate limit with Retry-After', async (t) => {
  const env = navEnv()
  mockGraphHopper(t, () => new Response('rate limited', { status: 429, headers: { 'Retry-After': '30' } }))
  const response = await fetchWorker(navRequest(), env)
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('Retry-After'), '30')
  assert.match((await response.json()).error, /回数が多すぎます/)
})

test('nav routes beyond the 50km cap are refused', async (t) => {
  const env = navEnv()
  mockGraphHopper(t, () => Response.json({ paths: [{ ...okNavPath, distance: 50001 }] }))
  const response = await fetchWorker(navRequest(), env)
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /50kmまで/)
})

test('nav routing reports a missing GraphHopper configuration as unavailable', async (t) => {
  const env = createEnv()
  assert.equal(env.database != null, true)
  const { calls } = mockGraphHopper(t, () => Response.json({ paths: [okNavPath] }))
  const response = await fetchWorker(navRequest({}, { router: 'graphhopper' }), env)
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('Retry-After'), '15')
  assert.equal((await response.json()).error, 'ナビゲーション経路検索は現在利用できません')
  assert.equal(calls.length, 0)
})

// OSRM mode is the default (no NAV_ROUTER_MODE): one upstream call returns the
// alternatives, and D1 reports only choose among them.
function mockOsrm(t: TestContext, respond: RouterRespond): Array<{ url: string; headers: Record<string, string> }> {
  const calls: Array<{ url: string; headers: Record<string, string> }> = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options?: RequestInit) => {
    calls.push({ url: String(url), headers: options?.headers as Record<string, string> })
    return respond(String(url), options)
  })
  return calls
}

function osrmRoute(coordinates: number[][], distance: number, duration = 600) {
  return {
    distance,
    duration,
    geometry: { type: 'LineString', coordinates },
    legs: [{
      steps: [
        { name: '', ref: null, distance: distance / 2, maneuver: { type: 'depart', modifier: null, location: coordinates[0] } },
        { name: '到着通り', distance: distance / 2, maneuver: { type: 'arrive', modifier: null, location: coordinates.at(-1) } },
      ],
    }],
  }
}

test('nav OSRM mode asks for alternatives and picks the report-free line', async (t) => {
  const env = createEnv()
  const reportId = await createReport(t, env, {
    lat: 35.685, lng: 139.765,
    start_lat: 35.685, start_lng: 139.765, end_lat: 35.6851, end_lng: 139.7651,
    difficulty: 2, road_geometry: [[35.685, 139.765], [35.6851, 139.7651]],
  })
  const alongReport = osrmRoute([[139.76, 35.68], [139.765, 35.685], [139.77, 35.69]], 3000)
  const clean = osrmRoute([[139.76, 35.68], [139.7605, 35.689], [139.77, 35.69]], 4000, 700)
  const calls = mockOsrm(t, () => Response.json({ code: 'Ok', routes: [alongReport, clean] }))
  const response = await fetchWorker(navRequest({ vias: [[35.684, 139.768]] }), env)
  assert.equal(response.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(
    calls[0].url,
    'https://routing.openstreetmap.de/routed-bike/route/v1/riding/139.76,35.68;139.768,35.684;139.77,35.69?alternatives=3&overview=full&geometries=geojson&steps=true',
  )
  assert.equal(calls[0].headers['User-Agent'], 'cycload/1.0 (+https://yf-1229.github.io/cycload/)')
  const json = await response.json()
  assert.deepEqual(json.points, clean.geometry)
  assert.equal(json.distance, 4000)
  assert.equal(json.time, 700000)
  assert.deepEqual(json.instructions.map((instruction: { sign: number }) => instruction.sign), [0, 4])
  assert.equal(json.instructions[1].street_name, '到着通り')
  assert.deepEqual(json.applied_report_ids, [reportId])
})

test('nav OSRM alternatives are chosen by personal avoid and block too', async (t) => {
  const env = createEnv()
  const alongAvoid = osrmRoute([[139.76, 35.68], [139.765, 35.685], [139.77, 35.69]], 3000)
  const clean = osrmRoute([[139.76, 35.68], [139.7605, 35.689], [139.77, 35.69]], 4000)
  mockOsrm(t, () => Response.json({ code: 'Ok', routes: [alongAvoid, clean] }))
  const avoid = [{ points: [[35.685, 139.765], [35.6851, 139.7651]], mode: 'block' }]
  const response = await fetchWorker(navRequest({ personal_avoid: avoid }, { ip: '203.0.113.70' }), env)
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).points, clean.geometry)
})

test('nav OSRM failures keep the app on its 15s retry cadence', async (t) => {
  const env = createEnv()
  const logged: string[] = []
  t.mock.method(console, 'error', (line: string) => logged.push(String(line)))
  const respondList = [
    () => new Response('upstream error', { status: 500 }),
    () => new Response('rate limited', { status: 429 }),
    () => { const error = new Error('The operation was aborted due to timeout'); error.name = 'TimeoutError'; throw error },
    () => { throw new Error('network down') },
    () => Response.json({ code: 'NoRoute', routes: [] }),
  ]
  for (const [index, respond] of respondList.entries()) {
    mockOsrm(t, respond)
    const response = await fetchWorker(navRequest({}, { ip: `203.0.113.${71 + index}` }), env)
    assert.equal(response.status, 503)
    assert.equal(response.headers.get('Retry-After'), '15')
    assert.equal((await response.json()).error, 'ナビゲーション経路検索サービスに接続できません')
  }
  // Coordinates must never reach the logs, even on the failure paths.
  assert.ok(logged.every((line) => !line.includes('139.7') && !line.includes('35.68')))
})

test('nav OSRM routes beyond the 50km cap are refused', async (t) => {
  const env = createEnv()
  t.mock.method(console, 'warn', () => {})
  mockOsrm(t, () => Response.json({
    code: 'Ok',
    routes: [osrmRoute([[139.76, 35.68], [139.77, 35.69]], 50001)],
  }))
  const response = await fetchWorker(navRequest(), env)
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /50kmまで/)
})

test('nav OSRM single-route answers are used and logged', async (t) => {
  const env = createEnv()
  const warnings: Array<Record<string, unknown>> = []
  t.mock.method(console, 'warn', (line: string) => warnings.push(JSON.parse(String(line))))
  mockOsrm(t, () => Response.json({
    code: 'Ok',
    routes: [osrmRoute([[139.76, 35.68], [139.77, 35.69]], 3000)],
  }))
  const response = await fetchWorker(navRequest(), env)
  assert.equal(response.status, 200)
  assert.deepEqual(warnings.map((entry) => entry.message), ['Nav OSRM returned a single route'])
})

test('nav router selection: osrm is the default and the query overrides the env mode', async (t) => {
  const env = navEnv()
  const calls = mockOsrm(t, () => Response.json({
    code: 'Ok',
    routes: [
      osrmRoute([[139.76, 35.68], [139.77, 35.69]], 3000),
      osrmRoute([[139.76, 35.68], [139.76, 35.69], [139.77, 35.69]], 3500),
    ],
  }))
  const response = await fetchWorker(navRequest({}, { router: 'osrm' }), env)
  assert.equal(response.status, 200)
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /routed-bike\/route\/v1\/riding\//)
  // An unknown mode is rejected before any upstream spend.
  const unknown = await fetchWorker(navRequest({}, { router: 'ferry', ip: '203.0.113.80' }), env)
  assert.equal(unknown.status, 400)
  assert.equal(calls.length, 1)
})

test('the cron purges legacy daily nav counters older than 25h', async () => {
  const env = createEnv()
  const now = Date.now()
  env.database.prepare('INSERT INTO nav_daily_requests (identifier, created_at) VALUES (?, ?)').run('id-1', new Date(now - 24 * 60 * 60 * 1000).toISOString())
  env.database.prepare('INSERT INTO nav_daily_requests (identifier, created_at) VALUES (?, ?)').run('id-2', new Date(now - 26 * 60 * 60 * 1000).toISOString())
  await purgeExpired(env, now)
  const remaining = env.database.prepare('SELECT identifier FROM nav_daily_requests ORDER BY identifier').all()
  assert.deepEqual(remaining.map((row) => row.identifier), ['id-1'])
})

test('reports carry the most recent confirmation date, cutoff-bounded', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env, {}, '203.0.113.1')
  // Backdate the submitter's automatic confirmation so the later confirm is
  // strictly newer even when both writes land in the same millisecond.
  env.database.prepare('UPDATE report_confirmations SET created_at = ? WHERE report_id = ?').run(new Date(Date.now() - 60 * 1000).toISOString(), id)
  const single = await (await fetchWorker(new Request('https://example.com/api/reports?south=35.67&west=139.75&north=35.69&east=139.78'), env)).json()
  const fresh = single.reports.find((report: { id: string; last_confirmed_at: string | null; confirmation_count: number }) => report.id === id)
  // The submitter's own automatic confirmation is the newest so far.
  assert.ok(fresh.last_confirmed_at, 'expected a last_confirmed_at for a fresh report')
  await fetchWorker(fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.2' } })), env)
  const confirmed = await (await fetchWorker(new Request('https://example.com/api/reports?south=35.67&west=139.75&north=35.69&east=139.78'), env)).json()
  const updated = confirmed.reports.find((report: { id: string; last_confirmed_at: string | null; confirmation_count: number }) => report.id === id)
  assert.ok(new Date(updated.last_confirmed_at).getTime() > new Date(fresh.last_confirmed_at).getTime(), 'a later confirmation must advance last_confirmed_at')
  // 31-day-old confirmations fall outside the cutoff: neither count nor date.
  env.database.prepare('UPDATE report_confirmations SET created_at = ?').run(new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString())
  const expired = await (await fetchWorker(new Request('https://example.com/api/reports?south=35.67&west=139.75&north=35.69&east=139.78'), env)).json()
  const staleReport = expired.reports.find((report: { id: string; last_confirmed_at: string | null; confirmation_count: number }) => report.id === id)
  assert.equal(staleReport.confirmation_count, 0)
  assert.equal(staleReport.last_confirmed_at, null)
})

test('IPv6 addresses inside one /64 share a single submission budget', async (t) => {
  const env = createEnv()
  // Five submissions from five rotating privacy addresses of one host: the
  // capped 5-per-10-minute budget must bind per /64, not per address.
  let accepted = 0
  for (let index = 0; index < 5; index++) {
    const response = await fetchWorker(reportRequest({}, `2001:db8:42::${index + 1}`), env)
    assert.equal(response.status, 201, `submission ${index + 1} must be accepted`)
    accepted++
  }
  const rotated = await fetchWorker(reportRequest({}, '2001:db8:42::abcd'), env)
  assert.equal(rotated.status, 429, 'a rotated address within the same /64 shares the budget')
  const otherPrefix = await fetchWorker(reportRequest({}, '2001:db8:43::1'), env)
  assert.equal(otherPrefix.status, 201, 'a different /64 has its own budget')
  // The stored identity is the v2 prefix-collapsed form.
  assert.ok((env.database.prepare('SELECT ip_address FROM reports LIMIT 1').get().ip_address as string).startsWith('v2:'))
})

test('IPv4-mapped IPv6 addresses share the IPv4 host budget', async (t) => {
  const env = createEnv()
  for (let index = 0; index < 5; index++) {
    assert.equal((await fetchWorker(reportRequest({}, '::ffff:203.0.113.7'), env)).status, 201)
  }
  // The plain dotted form must collide with the mapped form of the same host.
  const plain = await fetchWorker(reportRequest({}, '203.0.113.7'), env)
  assert.equal(plain.status, 429, 'the mapped form and the plain form are one host')
})

test('requests carrying a foreign Origin are rejected before any write or upstream call', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  const evilOrigin = 'https://evil.example'

  const confirm = await fetchWorker(fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.77', Origin: evilOrigin } })), env)
  assert.equal(confirm.status, 403)
  assert.equal((await confirm.json()).error, '許可されていない送信元です')

  const flag = await fetchWorker(new Request(`https://example.com/api/reports/${id}/flags`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.77', 'Content-Type': 'text/plain', Origin: evilOrigin }, body: JSON.stringify({ reason: '重複・スパム' }) }), env)
  assert.equal(flag.status, 403)

  const vote = await fetchWorker(new Request(`https://example.com/api/reports/${id}/helpful`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.77', Origin: evilOrigin } }), env)
  assert.equal(vote.status, 403)

  const calls = mockRouter(t, () => Response.json(okRoute))
  const route = await fetchWorker(new Request('https://example.com/api/route?coordinates=139.76,35.68;139.765,35.685', { headers: { 'CF-Connecting-IP': '203.0.113.77', Origin: evilOrigin } }), env)
  assert.equal(route.status, 403)
  assert.equal(calls.length, 0, 'the proxy must not reach the upstream for a foreign origin')

  const nav = await fetchWorker(new Request('https://example.com/api/nav/route', { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.77', 'Content-Type': 'application/json', Origin: evilOrigin }, body: JSON.stringify({ from: NAV_FROM, to: NAV_TO }) }), env)
  assert.equal(nav.status, 403)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM rate_buckets').get().count, 0, 'no quota bucket is spent on a rejected request')
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM report_confirmations WHERE report_id = ?').get(id).count, 1, 'only the submitter confirmation exists, no foreign confirm landed')
})

test('allowlisted and absent origins keep working across every gated route', async (t) => {
  const env = createEnv()
  const id = await createReport(t, env)
  // The SPA's own origin reaches the mutations despite being cross-origin.
  const confirm = await fetchWorker(fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.78', Origin: 'http://localhost:5173' } })), env)
  assert.equal(confirm.status, 200)
  const confirmByIp = await fetchWorker(fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.82', Origin: 'http://127.0.0.1:5173' } })), env)
  assert.equal(confirmByIp.status, 200)
  // A non-browser caller with no Origin header keeps the per-IP caps.
  const confirmNoOrigin = await fetchWorker(fromCountry(new Request(`https://example.com/api/reports/${id}/confirm`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.79' } })), env)
  assert.equal(confirmNoOrigin.status, 200)
  const allowedOriginOverride = { ...createEnv(), ALLOWED_ORIGINS: 'https://cycload.example.com' }
  const calls = mockRouter(t, () => Response.json(okRoute))
  const custom = await fetchWorker(new Request('https://example.com/api/route?coordinates=139.76,35.68;139.765,35.685', { headers: { 'CF-Connecting-IP': '203.0.113.80', Origin: 'https://cycload.example.com' } }), allowedOriginOverride)
  assert.equal(custom.status, 200)
  assert.equal(calls.length, 1, 'an allowlisted origin reaches the OSRM upstream')
})

test('the nav endpoint rejects non-JSON content types with no upstream call', async (t) => {
  const env = { ...createEnv(), NAV_ROUTER_URL: 'https://graphhopper.internal.example/' }
  const { calls } = mockGraphHopper(t, () => Response.json({ paths: [okNavPath] }))
  const textPlain = await fetchWorker(new Request('https://example.com/api/nav/route', { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.81', 'Content-Type': 'text/plain', Origin: 'https://yf-1229.github.io' }, body: JSON.stringify({ from: NAV_FROM, to: NAV_TO }) }), env)
  assert.equal(textPlain.status, 400)
  const noContentType = await fetchWorker(new Request('https://example.com/api/nav/route', { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.81', Origin: 'https://yf-1229.github.io' }, body: JSON.stringify({ from: NAV_FROM, to: NAV_TO }) }), env)
  assert.equal(noContentType.status, 400)
  assert.equal(calls.length, 0)
})
