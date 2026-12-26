import test from 'node:test'
import assert from 'node:assert/strict'
import { routeToGpx } from './gpx.ts'

test('GPX uses lat/lng points and escapes the track name', () => {
  const gpx = routeToGpx([[35, 139], [35.001, 139.001]] as [number, number][], 'A & B <ride>')
  assert.match(gpx, /<name>A &amp; B &lt;ride&gt;<\/name>/)
  assert.match(gpx, /<trkpt lat="35" lon="139"><\/trkpt>/)
  assert.match(gpx, /<trkpt lat="35\.001" lon="139\.001"><\/trkpt>/)
})

test('GPX import reads trkpt in either attribute order', async (t) => {
  const { parseGpxPoints } = await import('./gpx.ts')
  const latFirst = '<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="35" lon="139"/><trkpt lat="35.001" lon="139.001"/></trkseg></trk></gpx>'
  assert.deepEqual(parseGpxPoints(latFirst), [[35, 139], [35.001, 139.001]])
  const lonFirst = '<gpx><rte><rtept lon="139" lat="35"/><rtept lon="139.001" lat="35.001"/></rte></gpx>'
  assert.deepEqual(parseGpxPoints(lonFirst), [[35, 139], [35.001, 139.001]])
  assert.throws(() => parseGpxPoints('not xml'), /GPXファイルとして読み込めません/)
  assert.throws(() => parseGpxPoints('<gpx></gpx>'), /読み込める点がありません/)
})

test('dense tracks thin to planner waypoints within 1km', async (t) => {
  const { parseGpxPoints, decimateToPlannerPoints } = await import('./gpx.ts')
  const dense = Array.from({ length: 500 }, (_, index) => [35 + index * 0.0001, 139] as [number, number])
  const points = decimateToPlannerPoints(dense)
  assert.ok(points.length <= 50 && points.length >= 2)
  assert.deepEqual(points[0], { lat: 35, lng: 139 })
  assert.deepEqual((points.at(-1)! as { lat: number }).lat, 35 + 499 * 0.0001)
  for (let index = 1; index < points.length; index++) {
    const { distanceMeters } = await import('./distance.ts')
    assert.ok(distanceMeters(points[index - 1], points[index]) <= 1000)
  }
  const roundTrip = parseGpxPoints(`<gpx><trk><trkseg>${dense.map(([lat, lng]) => `<trkpt lat="${lat}" lon="${lng}"/>`).join('')}</trkseg></trk></gpx>`)
  assert.equal(roundTrip.length, 500)
})

test('over-long tracks are refused instead of degraded', async (t) => {
  const { decimateToPlannerPoints } = await import('./gpx.ts')
  const far = Array.from({ length: 100 }, (_, index) => [35 + index * 0.01, 139] as [number, number])
  assert.throws(() => decimateToPlannerPoints(far), /長すぎます/)
})
