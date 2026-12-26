import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ADMIN_OTP_COOKIE,
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
  buildCookie,
  clearCookie,
  constantTimeEqual,
  createAdminSession,
  createOtpChallenge,
  isAdminEmail,
  isAdminOtpConfigured,
  normalizeOtp,
  otpCodeHash,
  randomOtp,
  readAdminSession,
  readCookie,
  readOtpChallenge,
  sendOtpEmail,
  signValue,
  unsignValue,
} from './adminAuth.ts'

const env = {
  ADMIN_EMAIL: 'operator@example.com',
  ADMIN_SESSION_SECRET: 'session-secret',
  RESEND_API_KEY: 'resend-key',
  MAIL_FROM: 'no-reply@cycload.branchead.com',
}

const NOW = Date.UTC(2027, 0, 1)

function requestWithCookie(name: string, value: string | null) {
  return new Request('https://example.com/admin/login', { headers: value ? { Cookie: `${name}=${value}` } : {} })
}

test('a signed value round-trips and any edit breaks it', async () => {
  const signed = await signValue(env, { v: 1, email: 'operator@example.com' })
  assert.deepEqual(await unsignValue(env, signed), { v: 1, email: 'operator@example.com' })
  assert.equal(await unsignValue(env, `${signed}x`), null)
  assert.equal(await unsignValue(env, signed!.slice(0, -2)), null)
  assert.equal(await unsignValue(env, 'garbage'), null)
  // Another secret must not validate the value.
  assert.equal(await unsignValue({ ...env, ADMIN_SESSION_SECRET: 'other' }, signed), null)
  // No secret at all fails closed rather than accepting the cookie.
  assert.equal(await unsignValue({ ...env, ADMIN_SESSION_SECRET: undefined }, signed), null)
})

test('a session is honoured only for the configured address and while unexpired', async () => {
  const session = await createAdminSession(env, { email: 'Operator@Example.com' }, NOW)
  assert.ok(session)
  const read = await readAdminSession(requestWithCookie(ADMIN_SESSION_COOKIE, session), env, NOW)
  assert.equal(read!.email, 'Operator@Example.com')
  assert.equal(read!.sub, null)
  assert.equal(read!.exp, Math.floor(NOW / 1000) + ADMIN_SESSION_TTL_SECONDS)

  // Expired.
  assert.equal(await readAdminSession(requestWithCookie(ADMIN_SESSION_COOKIE, session), env, NOW + ADMIN_SESSION_TTL_SECONDS * 1000), null)
  // The env var is the authority: removing the address ends the session at once.
  assert.equal(await readAdminSession(requestWithCookie(ADMIN_SESSION_COOKIE, session), { ...env, ADMIN_EMAIL: 'someone@example.com' }, NOW), null)
  assert.equal(await readAdminSession(requestWithCookie(ADMIN_SESSION_COOKIE, session), { ...env, ADMIN_EMAIL: '' }, NOW), null)
  // No cookie, garbage cookie, and an unsigned claim are all rejected.
  assert.equal(await readAdminSession(requestWithCookie(ADMIN_SESSION_COOKIE, ''), env, NOW), null)
  assert.equal(await readAdminSession(requestWithCookie(ADMIN_SESSION_COOKIE, 'nonsense'), env, NOW), null)
  const forged = Buffer.from(JSON.stringify({ v: 1, email: 'operator@example.com', exp: 99999999999 })).toString('base64url')
  assert.equal(await readAdminSession(requestWithCookie(ADMIN_SESSION_COOKIE, `${forged}.${'A'.repeat(43)}`), env, NOW), null)
})

test('a non-admin address never mints a session', async () => {
  assert.equal(await createAdminSession(env, { email: 'stranger@example.com' }, NOW), null)
  assert.equal(isAdminEmail(env, '  OPERATOR@example.com '), true)
  assert.equal(isAdminEmail({ ADMIN_EMAIL: 'a@example.com, b@example.com' }, 'b@example.com'), true)
  assert.equal(isAdminEmail({ ADMIN_EMAIL: '' }, 'b@example.com'), false)
  assert.equal(isAdminEmail(env, null), false)
})

test('the challenge cookie names one challenge and expires with it', async () => {
  const id = 'challenge-id'
  const signed = await createOtpChallenge(env, id, NOW)
  assert.deepEqual(await readOtpChallenge(requestWithCookie(ADMIN_OTP_COOKIE, signed), env, NOW), { id, exp: Math.floor(NOW / 1000) + OTP_TTL_SECONDS })
  assert.equal(await readOtpChallenge(requestWithCookie(ADMIN_OTP_COOKIE, signed), env, NOW + (OTP_TTL_SECONDS + 1) * 1000), null)
  assert.equal(await readOtpChallenge(requestWithCookie(ADMIN_OTP_COOKIE, ''), env, NOW), null)
  // A challenge cookie cannot be minted without the session secret.
  assert.equal(await createOtpChallenge({ ...env, ADMIN_SESSION_SECRET: undefined }, id, NOW), null)
})

test('cookies are HttpOnly, Secure, SameSite=Lax and clearable', () => {
  const cookie = buildCookie(ADMIN_SESSION_COOKIE, 'value', { maxAge: 60 })
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=60']) assert.ok(cookie.includes(attribute), attribute)
  assert.ok(clearCookie(ADMIN_SESSION_COOKIE).includes('Max-Age=0'))
  const request = new Request('https://example.com', { headers: { Cookie: `a=1; ${ADMIN_SESSION_COOKIE}=two=2=; b=3` } })
  assert.equal(readCookie(request, ADMIN_SESSION_COOKIE), 'two=2=')
  assert.equal(readCookie(request, 'missing'), null)
  assert.equal(readCookie(new Request('https://example.com'), ADMIN_SESSION_COOKIE), null)
})

test('a code is six digits, uniform-looking, and normalized but not loosened', () => {
  const codes = new Set()
  for (let index = 0; index < 200; index++) {
    const code = randomOtp()
    assert.match(code, /^\d{6}$/)
    codes.add(code)
  }
  // 200 draws from a million values colliding everywhere would mean a broken
  // generator; a handful of repeats is expected, a constant is not.
  assert.ok(codes.size > 190, `only ${codes.size} distinct codes`)

  assert.equal(normalizeOtp('123 456'), '123456')
  assert.equal(normalizeOtp('123-456'), '123456')
  assert.equal(normalizeOtp(' 123456 '), '123456')
  assert.equal(normalizeOtp('12345'), null)
  assert.equal(normalizeOtp('1234567'), null)
  assert.equal(normalizeOtp('abcdef'), null)
  assert.equal(normalizeOtp(''), null)
  assert.equal(normalizeOtp(null), null)
})

test('the stored code hash is keyed, challenge-scoped, and compared safely', async () => {
  const first = await otpCodeHash(env, 'challenge-a', '123456')
  assert.match(first!, /^[0-9a-f]{64}$/)
  assert.equal(await otpCodeHash(env, 'challenge-a', '123456'), first)
  // The same code in another challenge, or another code in this one, differs.
  assert.notEqual(await otpCodeHash(env, 'challenge-b', '123456'), first)
  assert.notEqual(await otpCodeHash(env, 'challenge-a', '123457'), first)
  // Another secret cannot reproduce it, and no secret gives no hash at all.
  assert.notEqual(await otpCodeHash({ ...env, ADMIN_SESSION_SECRET: 'other' }, 'challenge-a', '123456'), first)
  assert.equal(await otpCodeHash({ ...env, ADMIN_SESSION_SECRET: undefined }, 'challenge-a', '123456'), null)

  assert.equal(constantTimeEqual(first, first), true)
  assert.equal(constantTimeEqual(first, `${first!.slice(0, -1)}0`), false)
  assert.equal(constantTimeEqual(first, first!.slice(0, -2)), false)
  assert.equal(constantTimeEqual(null, first), false)
})

test('the login is configured only when every env value is present', () => {
  assert.equal(isAdminOtpConfigured(env), true)
  for (const key of ['ADMIN_EMAIL', 'ADMIN_SESSION_SECRET', 'RESEND_API_KEY', 'MAIL_FROM']) {
    assert.equal(isAdminOtpConfigured({ ...env, [key]: '' }), false, key)
  }
  assert.equal(OTP_MAX_ATTEMPTS, 5)
})

test('the code is mailed to ADMIN_EMAIL through Resend', async () => {
  // seen is assigned by the mock below; the definite-assignment marker only
  // tells the type system what the assertion flow already guarantees.
  let seen!: { url: string; options: RequestInit; body: { from: string; to: string[]; subject: string; text: string; html: string } }
  const ok = async (url: string | URL | Request, options?: RequestInit) => {
    seen = { url: String(url), options: options as RequestInit, body: JSON.parse(options?.body as string) }
    return { ok: true }
  }
  assert.equal(await sendOtpEmail(env, { code: '123456' }, ok), true)
  assert.equal(seen.url, 'https://api.resend.com/emails')
  assert.equal(seen.options.method, 'POST')
  assert.equal((seen.options.headers as Record<string, string>).Authorization, `Bearer ${env.RESEND_API_KEY}`)
  assert.equal(seen.body.from, env.MAIL_FROM)
  assert.deepEqual(seen.body.to, [env.ADMIN_EMAIL])
  assert.ok(seen.body.subject.includes('123456'))
  assert.ok(seen.body.text.includes('123456'))
  assert.ok(seen.body.html.includes('123456'))
  // The plain-text part is not optional: it is what a text-only client shows.
  assert.ok(seen.body.text.includes('10分以内'))

  const rejected = async () => ({ ok: false, status: 422 })
  assert.equal(await sendOtpEmail(env, { code: '123456' }, rejected), false)
  const broken = async () => { throw new Error('offline') }
  assert.equal(await sendOtpEmail(env, { code: '123456' }, broken), false)
  // Unconfigured sends nothing at all rather than posting without a key.
  let called = false
  const never = async () => { called = true; return { ok: true } }
  assert.equal(await sendOtpEmail({ ...env, RESEND_API_KEY: '' }, { code: '123456' }, never), false)
  assert.equal(called, false)
})
