import test from 'node:test'
import assert from 'node:assert/strict'
import { formatAgeLabel } from './freshness.js'

const NOW = Date.parse('2026-11-08T12:00:00.000Z')

test('formatAgeLabel renders relative Japanese ages', () => {
  assert.equal(formatAgeLabel('2026-11-08T09:00:00.000Z', NOW), '今日')
  assert.equal(formatAgeLabel('2026-11-07T12:00:00.000Z', NOW), '1日前')
  assert.equal(formatAgeLabel('2026-11-01T12:00:00.000Z', NOW), '7日前')
  assert.equal(formatAgeLabel('2026-10-01T12:00:00.000Z', NOW), '1か月前')
  assert.equal(formatAgeLabel('2025-12-08T12:00:00.000Z', NOW), '11か月前')
  assert.equal(formatAgeLabel('2025-11-08T12:00:00.000Z', NOW), '1年前')
  assert.equal(formatAgeLabel('2024-11-08T12:00:00.000Z', NOW), '2年前')
})

test('formatAgeLabel returns null for unusable dates', () => {
  assert.equal(formatAgeLabel(null, NOW), null)
  assert.equal(formatAgeLabel('', NOW), null)
  assert.equal(formatAgeLabel('not-a-date', NOW), null)
})

test('the unseen future still reads as today, not a negative age', () => {
  assert.equal(formatAgeLabel('2026-11-09T00:00:00.000Z', NOW), '今日')
})
