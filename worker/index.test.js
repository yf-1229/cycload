import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { inspectPhoto, isAdmin } from './index.js'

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
