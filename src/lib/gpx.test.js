import test from 'node:test'
import assert from 'node:assert/strict'
import { routeToGpx } from './gpx.js'

test('GPX uses lat/lng points and escapes the track name', () => {
  const gpx = routeToGpx([[35, 139], [35.001, 139.001]], 'A & B <ride>')
  assert.match(gpx, /<name>A &amp; B &lt;ride&gt;<\/name>/)
  assert.match(gpx, /<trkpt lat="35" lon="139"><\/trkpt>/)
  assert.match(gpx, /<trkpt lat="35\.001" lon="139\.001"><\/trkpt>/)
})
