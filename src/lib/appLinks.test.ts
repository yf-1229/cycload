import test from 'node:test'
import assert from 'node:assert/strict'
import { playStoreUrl } from './appLinks.ts'

test('playStoreUrl accepts an https Play listing', () => {
  assert.equal(
    playStoreUrl('https://play.google.com/store/apps/details?id=jp.cycload.navapp'),
    'https://play.google.com/store/apps/details?id=jp.cycload.navapp',
  )
  // The internal/closed track is the same host, so the #43 rollout needs no
  // second code path and no rebuild of the fallback.
  assert.match(playStoreUrl('https://play.google.com/apps/testing/jp.cycload.navapp') as string, /^https:\/\/play\.google\.com\//)
})

test('playStoreUrl refuses anything that is not a Play listing', () => {
  for (const bad of [
    '',
    '   ',
    null,
    42,
    'not a url',
    'http://play.google.com/store/apps/details?id=jp.cycload.navapp',
    'https://example.com/store/apps/details?id=jp.cycload.navapp',
    'https://play.google.com.example.com/store',
  ]) {
    assert.equal(playStoreUrl(bad), null, `expected null for ${String(bad)}`)
  }
})

test('playStoreUrl falls back to 準備中 when the build has no listing', () => {
  // Unset in this environment (Node has no import.meta.env), which is today's
  // production state: the app is announced as in preparation, not installable.
  assert.equal(playStoreUrl(undefined), null)
})
