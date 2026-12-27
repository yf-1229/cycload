import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import worker from './index.ts'

// --- Test-only doubles -------------------------------------------------------
// Same mock-D1 style as index.test.ts: a node:sqlite in-memory database behind a
// structural D1 wrapper, with every migration applied.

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
  ASSETS: { fetch(request: Request): Promise<Response> }
}

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> }

const fetchWorker = worker.fetch as unknown as <E>(request: Request, env: E) => Promise<TestResponse>

test.beforeEach((t) => {
  // Only hCaptcha siteverify is called from these routes; the mock answers it.
  const { mock } = t as TestContext
  mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    assert.equal(url, 'https://api.hcaptcha.com/siteverify')
    const form = new URLSearchParams(options.body as string | URLSearchParams)
    assert.equal(form.get('secret'), 'hcaptcha-secret')
    assert.equal(form.get('sitekey'), 'site-key')
    return Response.json({ success: form.get('response') === 'valid-captcha' })
  })
})

function createEnv(): TestEnv {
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
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }) },
  }
}

// --- Request helpers ---------------------------------------------------------

function fromCountry(request: Request, country = 'JP'): Request {
  Object.defineProperty(request, 'cf', { value: { country }, configurable: true })
  return request
}

// 約200mの南北の区間（セル境界から離した座標）。
const SEG_A: [number, number][] = [[35.00025, 139.00025], [35.00205, 139.00025]]

// i ごとに約2.2kmずつ離した別区間（レート制限テスト用に多数の別キーが要る）。
function seg(i: number): [number, number][] {
  return [[35 + 0.02 * i, 139], [35 + 0.02 * i + 0.0018, 139]]
}

const BASE_HEADERS = { 'Content-Type': 'application/json', Origin: 'https://cycload.branchead.com' }

function postReaction(body: unknown, { ip = '203.0.113.1', country = 'JP', origin = 'https://cycload.branchead.com' }: { ip?: string; country?: string; origin?: string } = {}): Request {
  const headers: Record<string, string> = { ...BASE_HEADERS, 'CF-Connecting-IP': ip }
  if (origin) headers.Origin = origin
  return fromCountry(new Request('https://cycload.branchead.com/api/reactions', { method: 'POST', headers, body: JSON.stringify(body) }), country)
}

function deleteReaction(segmentKey: string, { ip = '203.0.113.1', country = 'JP' }: { ip?: string; country?: string } = {}): Request {
  return fromCountry(new Request(`https://cycload.branchead.com/api/reactions/${segmentKey}`, {
    method: 'DELETE',
    headers: { 'CF-Connecting-IP': ip, Origin: 'https://cycload.branchead.com' },
  }), country)
}

function getReactions(query = '', country = 'JP'): Request {
  return fromCountry(new Request(`https://cycload.branchead.com/api/reactions${query}`, { headers: { 'CF-Connecting-IP': '203.0.113.9' } }), country)
}

function getPopular(query: string): Request {
  return fromCountry(new Request(`https://cycload.branchead.com/api/reactions/popular${query}`, { headers: { 'CF-Connecting-IP': '203.0.113.9' } }))
}

async function postOk(env: TestEnv, body: unknown, ip?: string) {
  const res = await fetchWorker(postReaction(body, ip ? { ip } : {}), env)
  // 失敗時だけボディを読む（成功時に json() を評価すると後続の res.json() が読めない）。
  if (res.status !== 200 && res.status !== 201) {
    assert.fail(`expected 200/201, got ${res.status}: ${JSON.stringify(await res.json())}`)
  }
  return res
}

function rowsForSegment(env: TestEnv, segmentKey: string): TestRow[] {
  return env.database.prepare('SELECT * FROM road_reactions WHERE segment_key = ?').all(segmentKey)
}

// --- Tests -------------------------------------------------------------------

test('POST/DELETE /api/reactions: 日本国外からのリクエストは403（GETはゲートなし）', async () => {
  const env = createEnv()
  const post = await fetchWorker(postReaction({ emoji: 'good', geometry: SEG_A }, { country: 'US' }), env)
  assert.equal(post.status, 403)
  const posted = await (await postOk(env, { emoji: 'good', geometry: SEG_A })).json()
  const del = await fetchWorker(deleteReaction(posted.segment_key, { country: 'US' }), env)
  assert.equal(del.status, 403)
  // ゲートで弾かれた削除では行が残る
  assert.equal(rowsForSegment(env, posted.segment_key).length, 1)
  // 閲覧系GETはJPゲートの対象外
  const list = await fetchWorker(getReactions('', 'US'), env)
  assert.equal(list.status, 200)
})

test('POST/DELETE /api/reactions: 不正なOriginは403で書き込みも起きない', async () => {
  const env = createEnv()
  const post = await fetchWorker(postReaction({ emoji: 'good', geometry: SEG_A }, { origin: 'https://evil.example' }), env)
  assert.equal(post.status, 403)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM road_reactions').get().count, 0)
  const posted = await (await postOk(env, { emoji: 'good', geometry: SEG_A })).json()
  const badDel = await fetchWorker(fromCountry(new Request(`https://cycload.branchead.com/api/reactions/${posted.segment_key}`, {
    method: 'DELETE',
    headers: { 'CF-Connecting-IP': '203.0.113.1', Origin: 'https://evil.example' },
  })), env)
  assert.equal(badDel.status, 403)
  assert.equal(rowsForSegment(env, posted.segment_key).length, 1)
})

test('POST /api/reactions: 不正なemoji・geometryは400', async () => {
  const env = createEnv()
  assert.equal((await fetchWorker(postReaction({ emoji: 'unknown', geometry: SEG_A }), env)).status, 400)
  assert.equal((await fetchWorker(postReaction({ geometry: SEG_A }), env)).status, 400)
  assert.equal((await fetchWorker(postReaction({ emoji: 'good', geometry: [[35.0, 139.0]] }), env)).status, 400)
  // 20m未満の短すぎる区間
  assert.equal((await fetchWorker(postReaction({ emoji: 'good', geometry: [[35.00025, 139.00025], [35.00025 + 0.0001, 139.00025]] }), env)).status, 400)
  // 日本の範囲外
  assert.equal((await fetchWorker(postReaction({ emoji: 'good', geometry: [[19.0, 139.0], [19.001, 139.0]] }), env)).status, 400)
  // 文字列数値はサーバー側検証で拒否
  assert.equal((await fetchWorker(postReaction({ emoji: 'good', geometry: [[35.00025, 139.00025], ['35.00205', 139.00025]] }), env)).status, 400)
  // 非JSONボディ
  const raw = await fetchWorker(fromCountry(new Request('https://cycload.branchead.com/api/reactions', {
    method: 'POST',
    headers: { ...BASE_HEADERS, 'CF-Connecting-IP': '203.0.113.1' },
    body: 'not json',
  })), env)
  assert.equal(raw.status, 400)
  assert.equal(env.database.prepare('SELECT COUNT(*) AS count FROM road_reactions').get().count, 0)
})

test('POST /api/reactions: 1人1区間1票（同じ絵文字の再POSTで増えず、付け替えで二重にならない）', async () => {
  const env = createEnv()
  const first = await postOk(env, { emoji: 'good', geometry: SEG_A }, '203.0.113.1')
  const firstBody = await first.json()
  assert.equal(first.status, 201)
  assert.equal(firstBody.count, 1)
  assert.equal(firstBody.mine, true)
  // 同じ絵文字の再POSTは冪等（レート制限もcaptchaも消費せず200）
  const again = await postOk(env, { emoji: 'good', geometry: SEG_A }, '203.0.113.1')
  assert.equal(again.status, 200)
  assert.equal((await again.json()).count, 1)
  // 付け替え（👍→✗）も既存行のUPDATEなので二重にならない
  const switched = await postOk(env, { emoji: 'blocked', geometry: SEG_A }, '203.0.113.1')
  assert.equal(switched.status, 200)
  assert.equal(rowsForSegment(env, firstBody.segment_key).length, 1)
  assert.equal(rowsForSegment(env, firstBody.segment_key)[0].emoji, 'blocked')
  // 集計でも good は 0、blocked は 1
  const list = await (await fetchWorker(getReactions('?south=34.9&west=138.9&north=35.1&east=139.1'), env)).json()
  assert.equal(list.reactions.length, 1)
  assert.equal(list.reactions[0].emoji, 'blocked')
  assert.equal(list.reactions[0].count, 1)
})

test('DELETE /api/reactions/:segmentKey: 自分の票のみ削除でき、冪等に200', async () => {
  const env = createEnv()
  const posted = await (await postOk(env, { emoji: 'good', geometry: SEG_A }, '203.0.113.1')).json()
  const segmentKey = posted.segment_key
  // 別人のDELETEは自分の票を消さない（が、冪等に200を返す）
  const other = await fetchWorker(deleteReaction(segmentKey, { ip: '203.0.113.2' }), env)
  assert.equal(other.status, 200)
  assert.equal(rowsForSegment(env, segmentKey).length, 1)
  // 自分のDELETEで消える
  const mine = await fetchWorker(deleteReaction(segmentKey, { ip: '203.0.113.1' }), env)
  assert.equal(mine.status, 200)
  assert.equal(rowsForSegment(env, segmentKey).length, 0)
  // 繰り返しDELETEも200（冪等）
  const repeat = await fetchWorker(deleteReaction(segmentKey, { ip: '203.0.113.1' }), env)
  assert.equal(repeat.status, 200)
  // 不正なキー形式は400
  assert.equal((await fetchWorker(deleteReaction('bogus-key'), env)).status, 400)
})

test('POST /api/reactions: レート制限（10分20件）を超えると429', async () => {
  const env = createEnv()
  for (let i = 0; i < 20; i++) {
    await postOk(env, { emoji: 'good', geometry: seg(i), hcaptcha_token: 'valid-captcha' }, '203.0.113.7')
  }
  const over = await fetchWorker(postReaction({ emoji: 'good', geometry: seg(20), hcaptcha_token: 'valid-captcha' }, { ip: '203.0.113.7' }), env)
  assert.equal(over.status, 429)
  // 別IPには別の予算がある
  await postOk(env, { emoji: 'good', geometry: seg(20) }, '203.0.113.8')
})

test('POST /api/reactions: レート制限競合（条件付きINSERTが0件）では429かつ票が書き込まれない', async () => {
  const env = createEnv()
  // 19件まで通す（10件目以降は段階的hCaptchaが要るので有効トークンを付ける）。
  for (let i = 0; i < 19; i++) {
    await postOk(env, { emoji: 'good', geometry: seg(i), hcaptcha_token: 'valid-captcha' }, '203.0.113.7')
  }
  // 事前チェック（count < 20）をすり抜けた直後に別リクエストが課金した競合を再現する:
  // 条件付きINSERTの実行直前に同じidentifierの行を1件追加する。
  const originalPrepare = env.DB.prepare.bind(env.DB)
  env.DB.prepare = (sql: string) => {
    const statement = originalPrepare(sql)
    if (!sql.includes('INSERT INTO reaction_requests')) return statement
    // bind() は新しい statement を返すので、run と bind の両方を wrap する。
    const wrap = (s: TestD1Statement): TestD1Statement => {
      const originalRun = s.run.bind(s)
      s.run = async () => {
        env.database.prepare('INSERT INTO reaction_requests (identifier, created_at) VALUES (?, ?)')
          .run(s.values[0], new Date().toISOString())
        return originalRun()
      }
      const originalBind = s.bind.bind(s)
      s.bind = (...values: unknown[]) => wrap(originalBind(...values))
      return s
    }
    return wrap(statement)
  }
  const before = env.database.prepare('SELECT COUNT(*) AS count FROM road_reactions').get().count as number
  const over = await fetchWorker(postReaction({ emoji: 'good', geometry: seg(19), hcaptcha_token: 'valid-captcha' }, { ip: '203.0.113.7' }), env)
  assert.equal(over.status, 429)
  // 429でも票は書き込まれない（バッチ競合で書き込まれてしまう回帰の防止）
  const after = env.database.prepare('SELECT COUNT(*) AS count FROM road_reactions').get().count as number
  assert.equal(after, before)
})

test('POST /api/reactions: 段階的hCaptcha（直近10分10件で428 captcha_required、有効トークンで成功・無効は400）', async () => {
  const env = createEnv()
  for (let i = 0; i < 10; i++) {
    await postOk(env, { emoji: 'good', geometry: seg(i) }, '203.0.113.3')
  }
  // 11件目: トークン無しは428 + captcha_required
  const noToken = await fetchWorker(postReaction({ emoji: 'good', geometry: seg(10) }, { ip: '203.0.113.3' }), env)
  assert.equal(noToken.status, 428)
  assert.equal((await noToken.json()).captcha_required, true)
  // 無効トークンは400
  const bad = await fetchWorker(postReaction({ emoji: 'good', geometry: seg(10), hcaptcha_token: 'wrong' }, { ip: '203.0.113.3' }), env)
  assert.equal(bad.status, 400)
  // 有効トークンなら投稿できる
  const ok = await postOk(env, { emoji: 'good', geometry: seg(10), hcaptcha_token: 'valid-captcha' }, '203.0.113.3')
  assert.equal((await ok.json()).count, 1)
})

test('GET /api/reactions: 👍と✗は分離して集計される（bounds検証つき）', async () => {
  const env = createEnv()
  await postOk(env, { emoji: 'good', geometry: SEG_A }, '203.0.113.11')
  await postOk(env, { emoji: 'good', geometry: SEG_A }, '203.0.113.12')
  await postOk(env, { emoji: 'blocked', geometry: SEG_A }, '203.0.113.13')
  const res = await fetchWorker(getReactions('?south=34.9&west=138.9&north=35.1&east=139.1'), env)
  assert.equal(res.status, 200)
  const { reactions } = await res.json()
  assert.equal(reactions.length, 2)
  const good = reactions.find((g: any) => g.emoji === 'good')
  const blocked = reactions.find((g: any) => g.emoji === 'blocked')
  assert.equal(good.count, 2)
  assert.equal(good.recent_count, 2)
  assert.equal(blocked.count, 1)
  // 範囲外を指すboundsなら出ない
  const empty = await (await fetchWorker(getReactions('?south=34.0&west=138.0&north=34.5&east=138.5'), env)).json()
  assert.equal(empty.reactions.length, 0)
  // 一部だけ付く・逆転したboundsは400
  assert.equal((await fetchWorker(getReactions('?south=34.9&west=138.9'), env)).status, 400)
  assert.equal((await fetchWorker(getReactions('?south=35.1&west=138.9&north=34.9&east=139.1'), env)).status, 400)
})

test('GET /api/reactions/popular: 👍のみ・半径内のみ・不正な現在地は400', async () => {
  const env = createEnv()
  // 同じ区間に 👍2件（別人）と✗5件（別人）
  await postOk(env, { emoji: 'good', geometry: SEG_A }, '203.0.113.21')
  await postOk(env, { emoji: 'good', geometry: SEG_A }, '203.0.113.22')
  for (let i = 0; i < 5; i++) {
    await postOk(env, { emoji: 'blocked', geometry: SEG_A, hcaptcha_token: 'valid-captcha' }, `203.0.114.${i}`)
  }
  // 遠い区間の👍（半径5km外）
  await postOk(env, { emoji: 'good', geometry: [[36.0, 139.0], [36.0018, 139.0]] }, '203.0.113.30')
  const res = await fetchWorker(getPopular('?lat=35.0005&lng=139.0005'), env)
  assert.equal(res.status, 200)
  const { reactions } = await res.json()
  assert.equal(reactions.length, 1)
  assert.equal(reactions[0].emoji, 'good')
  assert.equal(reactions[0].count, 2)
  assert.ok(reactions[0].distance_meters <= 5000)
  // 不正な現在地は400
  assert.equal((await fetchWorker(getPopular('?lat=abc&lng=139'), env)).status, 400)
  assert.equal((await fetchWorker(getPopular('?lat=91&lng=139'), env)).status, 400)
  assert.equal((await fetchWorker(getPopular('?lat=35'), env)).status, 400)
})
