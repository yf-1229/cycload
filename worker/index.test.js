import test from 'node:test'
import assert from 'node:assert/strict'
import { isAdmin } from './index.js'

test('admin token is required and matched', async () => {
  const request = (token) => new Request('https://example.com', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  assert.equal(await isAdmin(request(), { ADMIN_TOKEN: 'secret' }), false)
  assert.equal(await isAdmin(request('wrong'), { ADMIN_TOKEN: 'secret' }), false)
  assert.equal(await isAdmin(request('secret'), { ADMIN_TOKEN: 'secret' }), true)
})
