import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGpxTrackPoints } from './gpx.ts'
import {
  STOP_SPEED_KMH,
  SLOW_SPEED_KMH,
  MIN_CANDIDATE_SECONDS,
  MIN_SLOW_DISTANCE_METERS,
  MAX_CANDIDATES,
  extractRideReportCandidates,
} from './rideLog.ts'

const T0 = Date.parse('2026-01-01T00:00:00Z')
// ~11.1m per 0.0001 degrees of latitude at this latitude.
const STEP = 0.0001
// Point `steps` steps north of the origin, `seconds` after T0.
const at = (steps: number, seconds: number) => ({ lat: 35 + steps * STEP, lng: 139, time: T0 + seconds * 1000 })
// Steady riding: 10 steps (~111m) every 30s ≈ 13 km/h.
const FAST_STEPS = 10
const FAST_SECONDS = 30
const fast = (fromSteps: number, fromSeconds: number, toSteps: number, toSeconds: number) => [
  at(fromSteps, fromSeconds), at(toSteps, toSeconds),
]

test('thresholds are exported constants', () => {
  assert.ok(STOP_SPEED_KMH > 0 && SLOW_SPEED_KMH > STOP_SPEED_KMH)
  assert.ok(MIN_CANDIDATE_SECONDS > 0 && MIN_SLOW_DISTANCE_METERS > 0 && MAX_CANDIDATES > 0)
})

test('a slow stretch becomes a slow candidate', () => {
  // Fast, then ~133m in 120s (≈4 km/h < SLOW_SPEED_KMH), then fast again.
  const track = [...fast(0, 0, FAST_STEPS, FAST_SECONDS), at(FAST_STEPS + 12, 150), ...fast(FAST_STEPS + 12, 150, FAST_STEPS * 2 + 12, 180).slice(1)]
  const candidates = extractRideReportCandidates(track)
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].kind, 'slow')
  assert.ok(candidates[0].distanceMeters >= MIN_SLOW_DISTANCE_METERS)
  assert.ok(candidates[0].durationSeconds >= MIN_CANDIDATE_SECONDS)
  assert.ok(candidates[0].averageSpeedKmh < SLOW_SPEED_KMH)
  assert.deepEqual(candidates[0].start, { lat: 35 + FAST_STEPS * STEP, lng: 139 })
  assert.deepEqual(candidates[0].end, { lat: 35 + (FAST_STEPS + 12) * STEP, lng: 139 })
})

test('standing still becomes a stop candidate even with no distance', () => {
  const track = [...fast(0, 0, FAST_STEPS, FAST_SECONDS), at(FAST_STEPS, 180), ...fast(FAST_STEPS, 180, FAST_STEPS * 2, 210).slice(1)]
  const candidates = extractRideReportCandidates(track)
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].kind, 'stop')
  assert.ok(candidates[0].distanceMeters < MIN_SLOW_DISTANCE_METERS)
  assert.ok(candidates[0].durationSeconds >= MIN_CANDIDATE_SECONDS)
  assert.ok(candidates[0].averageSpeedKmh < STOP_SPEED_KMH)
})

test('normal riding produces no candidates', () => {
  const track = Array.from({ length: 21 }, (_, index) => at(index * FAST_STEPS, index * FAST_SECONDS))
  assert.deepEqual(extractRideReportCandidates(track), [])
})

test('a GPX without timestamps yields no candidates', () => {
  const gpx = '<gpx><trk><trkseg><trkpt lat="35" lon="139"/><trkpt lat="35.001" lon="139"/></trkseg></trk></gpx>'
  const points = parseGpxTrackPoints(gpx)
  assert.deepEqual(points.map((point) => point.time), [null, null])
  assert.deepEqual(extractRideReportCandidates(points), [])
})

test('fewer than two timed points yield no candidates', () => {
  assert.deepEqual(extractRideReportCandidates([at(0, 0)]), [])
  assert.deepEqual(extractRideReportCandidates([at(0, 0), { lat: 35.001, lng: 139, time: null }]), [])
  assert.deepEqual(extractRideReportCandidates([]), [])
  assert.deepEqual(extractRideReportCandidates(null), [])
})

test('hiccups shorter than the minimum duration are ignored', () => {
  // A 10s standstill: below MIN_CANDIDATE_SECONDS, and even a stop needs the
  // duration, so nothing is offered.
  const track = [...fast(0, 0, FAST_STEPS, FAST_SECONDS), at(FAST_STEPS, 40), ...fast(FAST_STEPS, 40, FAST_STEPS * 2, 70).slice(1)]
  assert.deepEqual(extractRideReportCandidates(track), [])
})

test('consecutive slow segments merge into one candidate', () => {
  // Two ~50m-in-90s segments back to back (≈2 km/h each), no fast segment between.
  const track = [at(0, 0), at(4.5, 90), at(9, 180)]
  const candidates = extractRideReportCandidates(track)
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].kind, 'slow')
  assert.ok(candidates[0].durationSeconds >= 180 - 1)
})

test('a stop with a short creep still reads as a stop', () => {
  // 20m in 60s then 120s standing: average ≈ 0.4 km/h < STOP_SPEED_KMH.
  const track = [at(0, 0), at(1.8, 60), at(1.8, 180)]
  const candidates = extractRideReportCandidates(track)
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].kind, 'stop')
})

test('the candidate list is capped at MAX_CANDIDATES, stops first', () => {
  const track = []
  let steps = 0
  let seconds = 0
  // Alternate 60s standstills with fast riding; more stops than the cap.
  for (let i = 0; i < MAX_CANDIDATES + 2; i++) {
    track.push(at(steps, seconds))
    seconds += FAST_SECONDS
    steps += FAST_STEPS
    track.push(at(steps, seconds))
    seconds += 60 // standing still: the next point is the same place, later
    track.push(at(steps, seconds))
    seconds += FAST_SECONDS
    steps += FAST_STEPS
  }
  const candidates = extractRideReportCandidates(track)
  assert.equal(candidates.length, MAX_CANDIDATES)
  assert.ok(candidates.every((candidate) => candidate.kind === 'stop'))
})

test('parseGpxTrackPoints reads <time> children and tolerates missing ones', () => {
  const gpx = `<?xml version="1.0"?><gpx><trk><trkseg>
<trkpt lat="35" lon="139"><time>2026-01-01T00:00:00Z</time></trkpt>
<trkpt lon="139" lat="35.001"><time>2026-01-01T00:01:00Z</time></trkpt>
<trkpt lat="35.002" lon="139"/>
</trkseg></trk></gpx>`
  assert.deepEqual(parseGpxTrackPoints(gpx), [
    { lat: 35, lng: 139, time: T0 },
    { lat: 35.001, lng: 139, time: T0 + 60000 },
    { lat: 35.002, lng: 139, time: null },
  ])
  assert.throws(() => parseGpxTrackPoints('not xml'), /GPXファイルとして読み込めません/)
  assert.throws(() => parseGpxTrackPoints('<gpx></gpx>'), /読み込める点がありません/)
})

test('an end-to-end GPX ride log yields its stop as a candidate', () => {
  const points = [at(0, 0), at(FAST_STEPS, 30), at(FAST_STEPS * 2, 60), at(FAST_STEPS * 2, 180), at(FAST_STEPS * 3, 210)]
  const gpx = `<gpx><trk><trkseg>${points.map((p) => `<trkpt lat="${p.lat}" lon="${p.lng}"><time>${new Date(p.time).toISOString()}</time></trkpt>`).join('')}</trkseg></trk></gpx>`
  const candidates = extractRideReportCandidates(parseGpxTrackPoints(gpx))
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].kind, 'stop')
  assert.deepEqual(candidates[0].start, { lat: 35 + FAST_STEPS * 2 * STEP, lng: 139 })
})
