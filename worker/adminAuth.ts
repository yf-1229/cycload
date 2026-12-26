// Admin access is a one-time code mailed to ADMIN_EMAIL, not a shared token and
// not a federated login: the browser never holds a long-lived credential, the
// code is stored only as a keyed hash and dies after one use, and the resulting
// session is a signed HttpOnly cookie. ADMIN_EMAIL stays the single authority —
// it is re-checked on every request, so changing the env var revokes an existing
// session at once instead of waiting out the cookie's lifetime.

export const ADMIN_SESSION_COOKIE = 'cycload_admin_session'
export const ADMIN_OTP_COOKIE = 'cycload_admin_otp'
export const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60
export const OTP_TTL_SECONDS = 10 * 60
export const OTP_MAX_ATTEMPTS = 5
export const OTP_DIGITS = 6

// The admin-auth subset of the Worker bindings. Optional because the code fails
// closed on any missing value (see signingKey / isAdminOtpConfigured), and the
// test suite exercises exactly that with partial env objects.
export interface AdminAuthEnv {
  ADMIN_EMAIL?: string
  ADMIN_SESSION_SECRET?: string
  RESEND_API_KEY?: string
  MAIL_FROM?: string
}

// Minimal structural type for the injectable fetch in sendOtpEmail: the real
// global fetch satisfies it, and so do the test doubles that answer with a bare
// `{ ok }` object (the provider body is never read).
type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<{ ok: boolean }>

// Shape of the JSON payload carried inside a signed value. Every field is
// unknown on purpose: unsignValue only guarantees a valid signature, so each
// reader re-validates what it relies on.
interface SignedPayload {
  v?: unknown
  email?: unknown
  sub?: unknown
  exp?: unknown
  id?: unknown
}

const SESSION_KEY_LABEL = 'cycload-admin-session-v1'
const OTP_KEY_LABEL = 'cycload-admin-otp-v1'
const RESEND_ENDPOINT = 'https://api.resend.com/emails'
const MAIL_TIMEOUT_MS = 10 * 1000

function toBase64Url(bytes: Uint8Array) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function toHex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function readCookie(request: Request, name: string): string | null {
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

export function buildCookie(name: string, value: string, { maxAge, path = '/' }: { maxAge: number; path?: string }): string {
  return [`${name}=${value}`, `Path=${path}`, 'HttpOnly', 'Secure', 'SameSite=Lax', `Max-Age=${maxAge}`].join('; ')
}

export function clearCookie(name: string, path = '/'): string {
  return buildCookie(name, '', { maxAge: 0, path })
}

/**
 * A uniform 6-digit code. Each digit draws a byte and rejects the top 6 values so
 * `byte % 10` cannot favour 0–5, which is the usual source of guessable codes.
 */
export function randomOtp() {
  let code = ''
  const buffer = new Uint8Array(32)
  while (code.length < OTP_DIGITS) {
    crypto.getRandomValues(buffer)
    for (const byte of buffer) {
      if (byte >= 250) continue
      code += String(byte % 10)
      if (code.length === OTP_DIGITS) break
    }
  }
  return code
}

/** Accepts what a human types: spaces and dashes allowed, nothing else. */
export function normalizeOtp(value: unknown): string | null {
  const digits = String(value ?? '').replace(/[\s-]/g, '')
  return new RegExp(`^\\d{${OTP_DIGITS}}$`).test(digits) ? digits : null
}

/** Compares two hex digests without leaking where they first differ. */
export function constantTimeEqual(left: unknown, right: unknown): boolean {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return difference === 0
}

async function signingKey(env: AdminAuthEnv): Promise<CryptoKey | null> {
  const secret = env.ADMIN_SESSION_SECRET
  // Without the secret nothing can be signed or verified, so every session read
  // fails closed rather than accepting an unsigned value.
  if (!secret) return null
  return crypto.subtle.importKey('raw', new TextEncoder().encode(`${SESSION_KEY_LABEL}\0${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function signValue(env: AdminAuthEnv, payload: unknown): Promise<string | null> {
  const key = await signingKey(env)
  if (!key) return null
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return `${body}.${toBase64Url(new Uint8Array(signature))}`
}

export async function unsignValue(env: AdminAuthEnv, value: string | null): Promise<unknown> {
  if (typeof value !== 'string') return null
  const separator = value.lastIndexOf('.')
  if (separator <= 0) return null
  const key = await signingKey(env)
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

/**
 * The stored form of a mailed code: a keyed hash of the challenge id and the
 * code, so a database read alone cannot sign in and a code from one challenge
 * cannot be replayed into another.
 */
export async function otpCodeHash(env: AdminAuthEnv, challengeId: unknown, code: unknown): Promise<string | null> {
  if (!env.ADMIN_SESSION_SECRET || typeof challengeId !== 'string' || typeof code !== 'string') return null
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`${OTP_KEY_LABEL}\0${env.ADMIN_SESSION_SECRET}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${challengeId}\0${code}`)))
}

export function isAdminEmail(env: AdminAuthEnv, email: unknown): boolean {
  if (typeof email !== 'string' || !email.trim()) return false
  const allowed = String(env.ADMIN_EMAIL || '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean)
  return allowed.includes(email.trim().toLowerCase())
}

export function isAdminOtpConfigured(env: AdminAuthEnv): boolean {
  return Boolean(env.ADMIN_EMAIL && env.ADMIN_SESSION_SECRET && env.RESEND_API_KEY && env.MAIL_FROM)
}

export async function createAdminSession(env: AdminAuthEnv, { email, sub = null }: { email: unknown; sub?: unknown }, now = Date.now()): Promise<string | null> {
  if (!isAdminEmail(env, email)) return null
  return signValue(env, { v: 1, email, sub, exp: Math.floor(now / 1000) + ADMIN_SESSION_TTL_SECONDS })
}

// The signed cookie is only a claim: it is honoured while the signature holds,
// it has not expired, and its address is still the one in ADMIN_EMAIL.
export async function readAdminSession(request: Request, env: AdminAuthEnv, now = Date.now()): Promise<{ email: string; sub: string | null; exp: number } | null> {
  const payload = (await unsignValue(env, readCookie(request, ADMIN_SESSION_COOKIE))) as SignedPayload | null
  if (!payload || payload.v !== 1) return null
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return null
  if (!isAdminEmail(env, payload.email)) return null
  // isAdminEmail guarantees a string; the cast only restores that fact for the type system.
  return { email: payload.email as string, sub: (payload.sub ?? null) as string | null, exp: payload.exp }
}

export async function createOtpChallenge(env: AdminAuthEnv, challengeId: unknown, now = Date.now()): Promise<string | null> {
  return signValue(env, { v: 1, id: challengeId, exp: Math.floor(now / 1000) + OTP_TTL_SECONDS })
}

/** The browser's proof that it is continuing its own challenge, not a stolen id. */
export async function readOtpChallenge(request: Request, env: AdminAuthEnv, now = Date.now()): Promise<{ id: string; exp: number } | null> {
  const payload = (await unsignValue(env, readCookie(request, ADMIN_OTP_COOKIE))) as SignedPayload | null
  if (!payload || payload.v !== 1 || typeof payload.id !== 'string') return null
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return null
  return { id: payload.id, exp: payload.exp }
}

/**
 * Sends the code through Resend. A provider failure is a failed login attempt
 * the operator can retry, never a silent success: the caller deletes the
 * challenge and says the mail could not be sent.
 */
export async function sendOtpEmail(env: AdminAuthEnv, { code, to = env.ADMIN_EMAIL }: { code: unknown; to?: string }, fetchImpl: FetchLike = fetch): Promise<boolean> {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM || typeof code !== 'string') return false
  const text = [
    'Cycload 管理画面のログインコードです。',
    '',
    code,
    '',
    `${Math.round(OTP_TTL_SECONDS / 60)}分以内に入力してください。このコードは1回だけ使えます。`,
    '心当たりがない場合は、このメールを無視してください。ログインは行われません。',
  ].join('\n')
  let response
  try {
    response = await fetchImpl(RESEND_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.MAIL_FROM,
        to: [to],
        subject: `Cycload 管理ログインコード ${code}`,
        text,
        html: `<p>Cycload 管理画面のログインコードです。</p><p style="font-size:24px;letter-spacing:.2em"><b>${code}</b></p><p>${Math.round(OTP_TTL_SECONDS / 60)}分以内に入力してください。このコードは1回だけ使えます。</p><p>心当たりがない場合は、このメールを無視してください。ログインは行われません。</p>`,
      }),
      signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
    })
  } catch {
    return false
  }
  // The provider body is never read: it can echo the recipient address.
  return response.ok
}
