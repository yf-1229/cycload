import test from 'node:test'
import assert from 'node:assert/strict'
import { collectStrokePoint, strokeToWaypoints } from './paintStroke.js'

test('5m未満の移動はrawに追加しない', () => {
  assert.equal(collectStrokePoint({ lat: 35, lng: 139 }, { lat: 35.00001, lng: 139 }), false)
  assert.equal(collectStrokePoint({ lat: 35, lng: 139 }, { lat: 35.001, lng: 139 }), true)
  assert.equal(collectStrokePoint(null, { lat: 35, lng: 139 }), true)
})

test('約2kmの直線なぞりはrouteで成功する（49分割で40m間隔）', () => {
  const raw = [{ lat: 35, lng: 139 }, { lat: 35.018, lng: 139 }]
  const result = strokeToWaypoints(raw, 'route')
  assert.equal(result.ok, true)
  assert.ok(result.waypoints.length >= 2)
})
