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

test('a placement task places on a tap, and still on a held press', () => {
  assert.equal(classifyPress({ coarse: true, downAt: 0, upAt: 120, movedPx: 0, tapPlaces: true }), 'place')
  assert.equal(classifyPress({ coarse: true, downAt: 0, upAt: LONG_PRESS_MS + 200, movedPx: 0, tapPlaces: true }), 'place')
  assert.equal(classifyPress({ coarse: true, downAt: 0, upAt: 120, movedPx: 13, tapPlaces: true }), 'ignore')
  assert.equal(classifyPress({ coarse: true, downAt: 0, upAt: 120, movedPx: NaN, tapPlaces: true }), 'ignore')
})

test('fine pointers keep the click path even in a placement task', () => {
  assert.equal(classifyPress({ coarse: false, downAt: 0, upAt: 120, movedPx: 0, tapPlaces: true }), 'tap')
})

test('a placement suppresses the click its release fires', () => {
  assert.equal(clickSuppressed({ placedAt: 1000, now: 1500 }), true)
  assert.equal(clickSuppressed({ placedAt: 1000, now: 1900 }), false)
  assert.equal(clickSuppressed({ placedAt: NaN, now: 1500 }), false)
})
