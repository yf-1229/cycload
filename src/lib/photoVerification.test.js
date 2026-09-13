import test from 'node:test'
import assert from 'node:assert/strict'
import { fitImageDimensions } from './photoVerification.js'

test('photos are limited to 2048px without enlargement', () => {
  assert.deepEqual(fitImageDimensions(4000, 3000), { width: 2048, height: 1536 })
  assert.deepEqual(fitImageDimensions(640, 480), { width: 640, height: 480 })
})
