// Admin access is a Google account, not a shared token: the browser never holds
// a credential, the Worker exchanges an authorization code for an ID token,
// verifies Google's signature on it, and then keeps the answer in a signed
// HttpOnly cookie. ADMIN_EMAIL stays the single authority — it is re-checked on
// every request, so changing the env var revokes an existing session at once
// instead of waiting out the cookie's lifetime.

export const ADMIN_SESSION_COOKIE = 'cycload_admin_session'
export const ADMIN_STATE_COOKIE = 'cycload_admin_state'
export const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60

const STATE_TTL_SECONDS = 10 * 60
// The session cookie is a one-way HMAC of this label plus the OAuth client
// secret, so the browser can read the email but cannot mint or edit a session
// without the secret. No extra secret to configure (and to forget after a
// Worker deletion).
const SESSION_KEY_LABEL = 'cycload-admin-session-v1'
const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
// Google answers with either spelling depending on the flow, and a token from
// another issuer must never pass.
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com']
const TOKEN_TIMEOUT_MS = 10 * 1000
const JWKS_TIMEOUT_MS = 8 * 1000
// Google rotates signing keys a few times a day and publishes a long max-age;
// an hour of memory plus a forced refetch on an unknown kid keeps the login
// working across a rotation without a fetch per request.
const JWKS_MAX_AGE_MS = 60 * 60 * 1000

function toBase64Url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function readCookie(request, name) {
  const header = request.headers.get('Cookie')
  if (!header) return null
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() !== name) continue
    return part.slice(separator + 1).trim() || null
  }
  return null
}

export function buildCookie(name, value, { maxAge, path = '/' }) {
  return [`${name}=${value}`, `Path=${path}`, 'HttpOnly', 'Secure', 'SameSite=Lax', `Max-Age=${maxAge}`].join('; ')
}

export function clearCookie(name, path = '/') {
  return buildCookie(name, '', { maxAge: 0, path })
}

export function randomToken(bytes = 32) {
  const value = new Uint8Array(bytes)
  crypto.getRandomValues(value)
  return toBase64Url(value)
}

async function sessionKey(env) {
  const secret = env.GOOGLE_CLIENT_SECRET
  // Without the client secret nothing can be signed or verified, so every
  // session read fails closed rather than accepting an unsigned value.
  if (!secret) return null
  return crypto.subtle.importKey('raw', new TextEncoder().encode(`${SESSION_KEY_LABEL}\0${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function signValue(env, payload) {
  const key = await sessionKey(env)
  if (!key) return null
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return `${body}.${toBase64Url(new Uint8Array(signature))}`
}

export async function unsignValue(env, value) {
  if (typeof value !== 'string') return null
  const separator = value.lastIndexOf('.')
  if (separator <= 0) return null
  const key = await sessionKey(env)
  if (!key) return null
  const body = value.slice(0, separator)
  try {
    const signature = fromBase64Url(value.slice(separator + 1))
    const valid = await crypto.subtle.verify('HMAC', key, signature, new TextEncoder().encode(body))
    if (!valid) return null
    return JSON.parse(new TextDecoder().decode(fromBase64Url(body)))
  } catch {
    return null
  }
}

export function isAdminEmail(env, email) {
  if (typeof email !== 'string' || !email.trim()) return false
  const allowed = String(env.ADMIN_EMAIL || '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean)
  return allowed.includes(email.trim().toLowerCase())
}

export function isAdminLoginConfigured(env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.ADMIN_EMAIL)
}

export async function createAdminSession(env, { email, sub }, now = Date.now()) {
  if (!isAdminEmail(env, email)) return null
  return signValue(env, { v: 1, email, sub: sub ?? null, exp: Math.floor(now / 1000) + ADMIN_SESSION_TTL_SECONDS })
}

// The signed cookie is only a claim: it is honoured while the signature holds,
// it has not expired, and its address is still the one in ADMIN_EMAIL.
export async function readAdminSession(request, env, now = Date.now()) {
  const payload = await unsignValue(env, readCookie(request, ADMIN_SESSION_COOKIE))
  if (!payload || payload.v !== 1) return null
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return null
  if (!isAdminEmail(env, payload.email)) return null
  return { email: payload.email, sub: payload.sub ?? null, exp: payload.exp }
}

export async function createAdminState(env, state, now = Date.now()) {
  return signValue(env, { v: 1, state, exp: Math.floor(now / 1000) + STATE_TTL_SECONDS })
}

export async function readAdminState(request, env, now = Date.now()) {
  const payload = await unsignValue(env, readCookie(request, ADMIN_STATE_COOKIE))
  if (!payload || payload.v !== 1 || typeof payload.state !== 'string') return null
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return null
  return { state: payload.state }
}

export function buildAuthorizeUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email',
    state,
    // Always show the chooser: a shared browser must not silently continue as
    // whoever signed in last.
    prompt: 'select_account',
    access_type: 'online',
  })
  return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`
}

export async function fetchGoogleIdToken({ code, clientId, clientSecret, redirectUri, fetchImpl = fetch }) {
  let response
  try {
    response = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    })
  } catch {
    return null
  }
  if (!response.ok) return null
  let data
  try { data = await response.json() } catch { return null }
  return typeof data?.id_token === 'string' ? data.id_token : null
}

let keyCache = { keys: new Map(), expires: 0 }

export function resetGoogleKeyCache() {
  keyCache = { keys: new Map(), expires: 0 }
}

async function loadGoogleKeys(fetchImpl, now, { force = false } = {}) {
  if (!force && now < keyCache.expires && keyCache.keys.size > 0) return keyCache.keys
  try {
    const response = await fetchImpl(GOOGLE_JWKS_URL, { signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) })
    if (!response.ok) return keyCache.keys.size > 0 ? keyCache.keys : null
    const body = await response.json()
    const keys = new Map()
    for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
      if (typeof jwk?.kid === 'string' && jwk.kty === 'RSA' && jwk.n && jwk.e) keys.set(jwk.kid, jwk)
    }
    if (keys.size === 0) return null
    keyCache = { keys, expires: now + JWKS_MAX_AGE_MS }
    return keys
  } catch {
    return keyCache.keys.size > 0 ? keyCache.keys : null
  }
}

/**
 * Returns the address Google signed for, or null. Only RS256 is accepted: an
 * `alg: none` or HS256 header would make the token self-certifying, which is
 * the classic way a JWT check is talked into trusting the attacker.
 */
export async function verifyGoogleIdToken(idToken, { clientId, fetchImpl = fetch, now = Date.now() } = {}) {
  if (!clientId || typeof idToken !== 'string') return null
  const parts = idToken.split('.')
  if (parts.length !== 3) return null
  const [headerPart, payloadPart, signaturePart] = parts

  let header
  let payload
  let signature
  try {
    header = JSON.parse(new TextDecoder().decode(fromBase64Url(headerPart)))
    payload = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadPart)))
    signature = fromBase64Url(signaturePart)
  } catch {
    return null
  }
  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string') return null

  let jwk = (await loadGoogleKeys(fetchImpl, now))?.get(header.kid)
  if (!jwk) jwk = (await loadGoogleKeys(fetchImpl, now, { force: true }))?.get(header.kid)
  if (!jwk) return null

  let verified = false
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    verified = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, new TextEncoder().encode(`${headerPart}.${payloadPart}`))
  } catch {
    return null
  }
  if (!verified) return null

  if (!GOOGLE_ISSUERS.includes(payload?.iss)) return null
  const audiences = Array.isArray(payload?.aud) ? payload.aud : [payload?.aud]
  if (!audiences.includes(clientId)) return null
  if (typeof payload?.exp !== 'number' || payload.exp * 1000 <= now) return null
  if (payload?.email_verified !== true && payload?.email_verified !== 'true') return null
  if (typeof payload?.email !== 'string' || !payload.email) return null
  return { email: payload.email, sub: typeof payload.sub === 'string' ? payload.sub : null }
}
