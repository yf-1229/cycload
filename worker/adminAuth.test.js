import test from 'node:test'
import assert from 'node:assert/strict'
import { base64UrlJson, signTestJwt, signTestJwtWithForeignKey, testJwks } from './fixtures/googleJwt.js'
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  ADMIN_STATE_COOKIE,
  buildAuthorizeUrl,
  buildCookie,
  clearCookie,
  createAdminSession,
  createAdminState,
  fetchGoogleIdToken,
  isAdminEmail,
  isAdminLoginConfigured,
  readAdminSession,
  readAdminState,
  readCookie,
  resetGoogleKeyCache,
  signValue,
  unsignValue,
  verifyGoogleIdToken,
} from './adminAuth.js'

const CLIENT_ID = 'client-id.apps.googleusercontent.com'
const env = {
  GOOGLE_CLIENT_ID: CLIENT_ID,
  GOOGLE_CLIENT_SECRET: 'client-secret',
  ADMIN_EMAIL: 'operator@example.com',
}

const NOW = Date.UTC(2027, 0, 1)

const signJwt = (claims, header) => signTestJwt(claims, header ? { header } : undefined)
const base64url = base64UrlJson

function claims(overrides = {}) {
  return {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    exp: Math.floor(NOW / 1000) + 600,
    email: 'operator@example.com',
    email_verified: true,
    sub: 'google-sub',
    ...overrides,
  }
}

function jwksFetch(keys = testJwks) {
  return async () => ({ ok: true, json: async () => ({ keys }) })
}

function sessionRequest(cookieValue) {
  return new Request('https://example.com/api/admin/flags', { headers: cookieValue ? { Cookie: `${ADMIN_SESSION_COOKIE}=${cookieValue}` } : {} })
}

test.beforeEach(() => resetGoogleKeyCache())

test('a signed value round-trips and any edit breaks it', async () => {
  const signed = await signValue(env, { v: 1, email: 'operator@example.com' })
  assert.deepEqual(await unsignValue(env, signed), { v: 1, email: 'operator@example.com' })
  assert.equal(await unsignValue(env, `${signed}x`), null)
  assert.equal(await unsignValue(env, signed.slice(0, -2)), null)
  assert.equal(await unsignValue(env, 'garbage'), null)
  // Another secret must not validate the value.
  assert.equal(await unsignValue({ ...env, GOOGLE_CLIENT_SECRET: 'other' }, signed), null)
  // No secret at all fails closed rather than accepting the cookie.
  assert.equal(await unsignValue({ ...env, GOOGLE_CLIENT_SECRET: undefined }, signed), null)
})

test('a session is honoured only for the configured address and while unexpired', async () => {
  const session = await createAdminSession(env, { email: 'Operator@Example.com', sub: 'google-sub' }, NOW)
  assert.ok(session)
  const read = await readAdminSession(sessionRequest(session), env, NOW)
  assert.equal(read.email, 'Operator@Example.com')
  assert.equal(read.sub, 'google-sub')
  assert.equal(read.exp, Math.floor(NOW / 1000) + ADMIN_SESSION_TTL_SECONDS)

  // Expired.
  assert.equal(await readAdminSession(sessionRequest(session), env, NOW + ADMIN_SESSION_TTL_SECONDS * 1000), null)
  // The env var is the authority: removing the address ends the session at once.
  assert.equal(await readAdminSession(sessionRequest(session), { ...env, ADMIN_EMAIL: 'someone@example.com' }, NOW), null)
  assert.equal(await readAdminSession(sessionRequest(session), { ...env, ADMIN_EMAIL: '' }, NOW), null)
  // No cookie, garbage cookie, and an unsigned claim are all rejected.
  assert.equal(await readAdminSession(sessionRequest(''), env, NOW), null)
  assert.equal(await readAdminSession(sessionRequest('nonsense'), env, NOW), null)
  const forged = base64url(JSON.stringify({ v: 1, email: 'operator@example.com', exp: 99999999999 }))
  assert.equal(await readAdminSession(sessionRequest(`${forged}.${'A'.repeat(43)}`), env, NOW), null)
})

test('a non-admin address never mints a session', async () => {
  assert.equal(await createAdminSession(env, { email: 'stranger@example.com' }, NOW), null)
  assert.equal(isAdminEmail(env, '  OPERATOR@example.com '), true)
  assert.equal(isAdminEmail({ ADMIN_EMAIL: 'a@example.com, b@example.com' }, 'b@example.com'), true)
  assert.equal(isAdminEmail({ ADMIN_EMAIL: '' }, 'b@example.com'), false)
  assert.equal(isAdminEmail(env, null), false)
  assert.equal(isAdminLoginConfigured(env), true)
  assert.equal(isAdminLoginConfigured({ GOOGLE_CLIENT_ID: CLIENT_ID }), false)
})

test('the state cookie ties the callback to this browser and expires', async () => {
  const state = 'state-abc'
  const signed = await createAdminState(env, state, NOW)
  const callback = () => new Request('https://example.com/api/admin/auth/callback', { headers: { Cookie: `${ADMIN_STATE_COOKIE}=${signed}` } })
  assert.deepEqual(await readAdminState(callback(), env, NOW), { state })
  assert.equal(await readAdminState(callback(), env, NOW + 11 * 60 * 1000), null)
  assert.equal(await readAdminState(new Request('https://example.com/api/admin/auth/callback'), env, NOW), null)
})

test('cookies are HttpOnly, Secure, SameSite=Lax and clearable', () => {
  const cookie = buildCookie(ADMIN_SESSION_COOKIE, 'value', { maxAge: 60 })
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=60']) assert.ok(cookie.includes(attribute), attribute)
  assert.ok(buildCookie(ADMIN_STATE_COOKIE, 'value', { maxAge: 60, path: '/api/admin/auth' }).includes('Path=/api/admin/auth'))
  assert.ok(clearCookie(ADMIN_SESSION_COOKIE).includes('Max-Age=0'))
  const request = new Request('https://example.com', { headers: { Cookie: `a=1; ${ADMIN_SESSION_COOKIE}=two=2=; b=3` } })
  assert.equal(readCookie(request, ADMIN_SESSION_COOKIE), 'two=2=')
  assert.equal(readCookie(request, 'missing'), null)
  assert.equal(readCookie(new Request('https://example.com'), ADMIN_SESSION_COOKIE), null)
})

test('the authorize URL asks for the email scope and carries the state', () => {
  const url = new URL(buildAuthorizeUrl({ clientId: CLIENT_ID, redirectUri: 'https://example.com/api/admin/auth/callback', state: 'xyz' }))
  assert.equal(url.origin, 'https://accounts.google.com')
  assert.equal(url.searchParams.get('client_id'), CLIENT_ID)
  assert.equal(url.searchParams.get('redirect_uri'), 'https://example.com/api/admin/auth/callback')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('scope'), 'openid email')
  assert.equal(url.searchParams.get('state'), 'xyz')
  // A shared browser must not silently resume the last account.
  assert.equal(url.searchParams.get('prompt'), 'select_account')
})

test('the code exchange returns the ID token or null', async () => {
  const ok = async (url, expected) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    assert.equal(expected.method, 'POST')
    const body = new URLSearchParams(expected.body)
    assert.equal(body.get('code'), 'the-code')
    assert.equal(body.get('client_secret'), 'client-secret')
    assert.equal(body.get('grant_type'), 'authorization_code')
    assert.equal(body.get('redirect_uri'), 'https://example.com/api/admin/auth/callback')
    return { ok: true, json: async () => ({ id_token: 'the-token' }) }
  }
  assert.equal(await fetchGoogleIdToken({ code: 'the-code', clientId: CLIENT_ID, clientSecret: 'client-secret', redirectUri: 'https://example.com/api/admin/auth/callback', fetchImpl: ok }), 'the-token')
  const rejected = async () => ({ ok: false, json: async () => ({ error: 'invalid_grant' }) })
  assert.equal(await fetchGoogleIdToken({ code: 'the-code', clientId: CLIENT_ID, clientSecret: 'client-secret', redirectUri: 'x', fetchImpl: rejected }), null)
  const broken = async () => { throw new Error('offline') }
  assert.equal(await fetchGoogleIdToken({ code: 'the-code', clientId: CLIENT_ID, clientSecret: 'client-secret', redirectUri: 'x', fetchImpl: broken }), null)
  const noToken = async () => ({ ok: true, json: async () => ({ access_token: 'only' }) })
  assert.equal(await fetchGoogleIdToken({ code: 'the-code', clientId: CLIENT_ID, clientSecret: 'client-secret', redirectUri: 'x', fetchImpl: noToken }), null)
})

test('a signed Google ID token yields the verified address', async () => {
  const account = await verifyGoogleIdToken(signJwt(claims()), { clientId: CLIENT_ID, fetchImpl: jwksFetch(), now: NOW })
  assert.deepEqual(account, { email: 'operator@example.com', sub: 'google-sub' })
  // Google mints the legacy `accounts.google.com` issuer too.
  assert.ok(await verifyGoogleIdToken(signJwt(claims({ iss: 'accounts.google.com' })), { clientId: CLIENT_ID, fetchImpl: jwksFetch(), now: NOW }))
})

test('a Google ID token is rejected for every disqualifying claim', async () => {
  const verify = (token, options = {}) => verifyGoogleIdToken(token, { clientId: CLIENT_ID, fetchImpl: jwksFetch(), now: NOW, ...options })
  // Signature: a token signed by another key, and a tampered payload.
  assert.equal(await verify(signTestJwtWithForeignKey(claims())), null)
  // A payload swapped under a genuine signature.
  const body = `${base64url({ alg: 'RS256', kid: 'test-kid' })}.${base64url(claims({ email: 'attacker@example.com' }))}`
  const genuine = signTestJwt(claims()).split('.')[2]
  assert.equal(await verify(`${body}.${genuine}`), null)
  // Algorithms that make the token self-certifying.
  assert.equal(await verify(signJwt(claims(), { alg: 'none', kid: 'test-kid' })), null)
  assert.equal(await verify(signJwt(claims(), { alg: 'HS256', kid: 'test-kid' })), null)
  // Claims.
  assert.equal(await verify(signJwt(claims({ aud: 'another-client' }))), null)
  assert.equal(await verify(signJwt(claims({ iss: 'https://evil.example.com' }))), null)
  assert.equal(await verify(signJwt(claims({ exp: Math.floor(NOW / 1000) - 1 }))), null)
  assert.equal(await verify(signJwt(claims({ email_verified: false }))), null)
  assert.equal(await verify(signJwt(claims({ email: undefined }))), null)
  // Malformed input.
  assert.equal(await verify('not-a-token'), null)
  assert.equal(await verify('a.b'), null)
  assert.equal(await verify(signJwt(claims()), { clientId: '' }), null)
  // An unknown key id forces one refetch and then fails instead of trusting it.
  assert.equal(await verify(signJwt(claims({}), { alg: 'RS256', kid: 'rotated' })), null)
})

test('an unreachable JWKS does not turn into an accepted token', async () => {
  const failing = async () => { throw new Error('offline') }
  assert.equal(await verifyGoogleIdToken(signJwt(claims()), { clientId: CLIENT_ID, fetchImpl: failing, now: NOW }), null)
  const emptySet = async () => ({ ok: true, json: async () => ({ keys: [] }) })
  assert.equal(await verifyGoogleIdToken(signJwt(claims()), { clientId: CLIENT_ID, fetchImpl: emptySet, now: NOW }), null)
})

test('the JWKS is cached, and a rotated kid refetches once', async () => {
  let calls = 0
  const counting = async () => { calls += 1; return { ok: true, json: async () => ({ keys: testJwks }) } }
  assert.ok(await verifyGoogleIdToken(signJwt(claims()), { clientId: CLIENT_ID, fetchImpl: counting, now: NOW }))
  assert.ok(await verifyGoogleIdToken(signJwt(claims()), { clientId: CLIENT_ID, fetchImpl: counting, now: NOW + 1000 }))
  assert.equal(calls, 1)
  resetGoogleKeyCache()
  assert.ok(await verifyGoogleIdToken(signJwt(claims()), { clientId: CLIENT_ID, fetchImpl: counting, now: NOW }))
  assert.equal(calls, 2)
})
