import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_ROAD_METERS, distanceMeters, pathDistanceMeters } from './distance.js'

test('road distance is measured across every selected segment', () => {
  const points = [{ lat: 35, lng: 135 }, { lat: 35.002, lng: 135 }, { lat: 35.004, lng: 135 }]
  assert.equal(pathDistanceMeters(points), distanceMeters(points[0], points[1]) + distanceMeters(points[1], points[2]))
  assert.ok(pathDistanceMeters(points) < MAX_ROAD_METERS)
  assert.ok(pathDistanceMeters([...points, { lat: 35.006, lng: 135 }]) > MAX_ROAD_METERS)
})
