import test from 'node:test'
import assert from 'node:assert/strict'
import { collectStrokePoint, strokeToWaypoints, applyEraser } from './paintStroke.js'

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

test('消しゴムは半径内の点を抜き最長区間を残す', () => {
  const line = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ lat: 35 + i * 0.001, lng: 139 }))
  // 0.001度≒111m。半径60mなら中心点のみ消え、[0-3]と[5-8]の2区間（各4点）が残る。
  const rest = applyEraser(line, [{ lat: 35.004, lng: 139 }], 60)
  assert.ok(rest.length >= 4 && rest.length < 9)
})

test('全消しは空配列になる', () => {
  const line = [{ lat: 35, lng: 139 }, { lat: 35.001, lng: 139 }]
  assert.deepEqual(applyEraser(line, line, 200), [])
})
