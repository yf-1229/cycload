// Test-only Google ID token material: one RSA key per process, so a test can
// present a token the Worker's RS256 check accepts, or one it must reject by
// signing with a different key.
import { createSign, generateKeyPairSync } from 'node:crypto'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const other = generateKeyPairSync('rsa', { modulusLength: 2048 })

export const testKeyId = 'test-kid'
export const testJwks = [{ ...publicKey.export({ format: 'jwk' }), kid: testKeyId, alg: 'RS256', use: 'sig' }]

export function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

export function signTestJwt(claims, { header = { alg: 'RS256', kid: testKeyId, typ: 'JWT' }, key = privateKey } = {}) {
  const body = `${base64UrlJson(header)}.${base64UrlJson(claims)}`
  return `${body}.${createSign('RSA-SHA256').update(body).sign(key).toString('base64url')}`
}

// A valid signature made by a key Google never published.
export function signTestJwtWithForeignKey(claims, header = { alg: 'RS256', kid: testKeyId, typ: 'JWT' }) {
  return signTestJwt(claims, { header, key: other.privateKey })
}
