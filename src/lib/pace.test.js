import test from 'node:test'
import assert from 'node:assert/strict'
import { PACE_PROFILES, paceKmh, estimateSeconds, formatDuration } from './pace.js'

test('pace profiles resolve with a sane default', () => {
  assert.equal(PACE_PROFILES.length, 3)
  assert.equal(paceKmh('brisk'), 20)
  assert.equal(paceKmh('unknown'), 15)
})

test('estimate scales with distance and speed', () => {
  assert.equal(estimateSeconds(15000, 15), 3600)
  assert.equal(estimateSeconds(0, 15), null)
  assert.equal(estimateSeconds(1000, 0), null)
})

test('durations read naturally in Japanese', () => {
  assert.equal(formatDuration(NaN), '—')
  assert.equal(formatDuration(10), '約1分未満')
  assert.equal(formatDuration(30), '約1分')
  assert.equal(formatDuration(1500), '約25分')
  assert.equal(formatDuration(3600), '約1時間')
  assert.equal(formatDuration(4800), '約1時間20分')
})
