import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyPress, clickSuppressed, LONG_PRESS_MS } from './press.js'

test('fine pointers keep tap-to-place', () => {
  assert.equal(classifyPress({ coarse: false, downAt: 0, upAt: 10, movedPx: 0 }), 'tap')
})

test('coarse pointers need a held press without drift', () => {
  assert.equal(classifyPress({ coarse: true, downAt: 0, upAt: LONG_PRESS_MS, movedPx: 0 }), 'place')
  assert.equal(classifyPress({ coarse: true, downAt: 0, upAt: LONG_PRESS_MS - 1, movedPx: 0 }), 'ignore')
  assert.equal(classifyPress({ coarse: true, downAt: 0, upAt: LONG_PRESS_MS + 900, movedPx: 13 }), 'ignore')
  assert.equal(classifyPress({ coarse: true, downAt: NaN, upAt: 999, movedPx: 0 }), 'ignore')
})

test('a placement suppresses the click its release fires', () => {
  assert.equal(clickSuppressed({ placedAt: 1000, now: 1500 }), true)
  assert.equal(clickSuppressed({ placedAt: 1000, now: 1900 }), false)
  assert.equal(clickSuppressed({ placedAt: NaN, now: 1500 }), false)
})
