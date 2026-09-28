import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_POINT_INTERVAL_METERS, distanceMeters, pathDistanceMeters } from './distance.js'

test('road distance is measured across every selected segment', () => {
  const points = [{ lat: 35, lng: 135 }, { lat: 35.002, lng: 135 }, { lat: 35.004, lng: 135 }]
  assert.equal(pathDistanceMeters(points), distanceMeters(points[0], points[1]) + distanceMeters(points[1], points[2]))
  assert.ok(distanceMeters(points[0], points[1]) < MAX_POINT_INTERVAL_METERS)
  assert.ok(distanceMeters({ lat: 35, lng: 135 }, { lat: 35.01, lng: 135 }) > MAX_POINT_INTERVAL_METERS)
})
