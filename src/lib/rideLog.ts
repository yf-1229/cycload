// Ride-log analysis for the after-ride report flow (#60): a GPX track recorded
// while riding is parsed client-side (parseGpxTrackPoints in gpx.ts) and the
// stretches where the rider slowed down or stopped become report candidates.
// The track itself never leaves the device; only the candidate the user picks
// is posted, through the existing road-report flow.
//
// All thresholds are constants here so the extraction is testable and tunable
// in one place.

import { distanceMeters } from './distance.ts'
import type { LatLng, RideReportCandidate, TrackPoint } from './types.ts'

// Below this speed the rider is standing still (GPS jitter included).
export const STOP_SPEED_KMH = 1.5
// Below this speed (and above STOP_SPEED_KMH) the stretch counts as "rode
// slowly". 8 km/h is roughly walking-with-a-bike pace.
export const SLOW_SPEED_KMH = 8
// Shorter hiccups are noise (a red light glance, GPS wobble), not a report.
export const MIN_CANDIDATE_SECONDS = 15
// A slow stretch must also cover real ground; a stop needs no distance.
export const MIN_SLOW_DISTANCE_METERS = 30
// One ride should not offer a wall of candidates; the worst come first.
export const MAX_CANDIDATES = 10
// A candidate also carries the recorded points of its span (evenly thinned to
// this cap) so a stretch longer than the 1km posting spacing rule can still be
// handed to the road report as intermediate points.
export const MAX_CANDIDATE_POINTS = 100

const speedKmh = (meters: number, seconds: number): number => (seconds > 0 ? (meters / seconds) * 3.6 : Infinity)

/** A track point whose timestamp is usable, so arithmetic on `time` is safe. */
type TimedPoint = TrackPoint & { time: number }

interface Segment {
  from: TimedPoint
  to: TimedPoint
  seconds: number
  meters: number
  kind: 'stop' | 'slow' | null
}

interface Span {
  from: TimedPoint
  to: TimedPoint
  segments: Segment[]
}

// Build candidates from timed track points. Points without a usable timestamp
// are dropped; if fewer than two timed points remain there is no speed
// information at all and the honest answer is "no candidates".
export function extractRideReportCandidates(trackPoints: unknown): RideReportCandidate[] {
  if (!Array.isArray(trackPoints)) return []
  const timed = trackPoints.filter((point): point is TimedPoint => Number.isFinite((point as TrackPoint)?.time))
  if (timed.length < 2) return []

  // Per-segment classification: consecutive slow/stopped segments merge into
  // one candidate span, so a long crawl with one faster breath inside it is
  // still a single "hard to ride here".
  const segments: Segment[] = []
  for (let index = 1; index < timed.length; index++) {
    const from = timed[index - 1]
    const to = timed[index]
    const seconds = (to.time - from.time) / 1000
    if (!(seconds > 0)) continue
    const meters = distanceMeters(from, to)
    const speed = speedKmh(meters, seconds)
    segments.push({
      from, to, seconds, meters,
      kind: speed < STOP_SPEED_KMH ? 'stop' : speed < SLOW_SPEED_KMH ? 'slow' : null,
    })
  }

  const candidates: RideReportCandidate[] = []
  let span: Span | null = null
  const flush = () => {
    if (!span) return
    const current: Span = span
    const durationSeconds = current.segments.reduce((total, segment) => total + segment.seconds, 0)
    const distance = current.segments.reduce((total, segment) => total + segment.meters, 0)
    const averageSpeedKmh = speedKmh(distance, durationSeconds)
    // A span made mostly of standing is a stop; one that merely crawled is a
    // slow stretch. Average speed decides, so a stop with a short creep at the
    // end still reads as "stopped here".
    const kind: 'stop' | 'slow' = averageSpeedKmh < STOP_SPEED_KMH ? 'stop' : 'slow'
    if (durationSeconds >= MIN_CANDIDATE_SECONDS && (kind === 'stop' || distance >= MIN_SLOW_DISTANCE_METERS)) {
      const recorded = [current.segments[0].from, ...current.segments.map((segment) => segment.to)]
      // Thin dense GPS sampling evenly, keeping both ends, so the span stays
      // small enough to hold while every gap stays inside the posting limits.
      const step = Math.max(1, Math.ceil(recorded.length / MAX_CANDIDATE_POINTS))
      const thinned = recorded.filter((_, index) => index % step === 0)
      if (thinned.at(-1) !== current.to) thinned.push(current.to)
      const points: LatLng[] = thinned.map(({ lat, lng }) => ({ lat, lng }))
      candidates.push({
        kind,
        start: { lat: current.from.lat, lng: current.from.lng },
        end: { lat: current.to.lat, lng: current.to.lng },
        startTime: current.from.time,
        endTime: current.to.time,
        distanceMeters: distance,
        durationSeconds,
        averageSpeedKmh,
        points,
      })
    }
    span = null
  }
  for (const segment of segments) {
    if (segment.kind === null) { flush(); continue }
    if (!span) span = { from: segment.from, to: segment.to, segments: [segment] }
    else { span.to = segment.to; span.segments.push(segment) }
  }
  flush()

  // Worst first: longer stops, then slower stretches.
  candidates.sort((a, b) => (a.kind === b.kind
    ? a.kind === 'stop' ? b.durationSeconds - a.durationSeconds : a.averageSpeedKmh - b.averageSpeedKmh
    : a.kind === 'stop' ? -1 : 1))
  return candidates.slice(0, MAX_CANDIDATES)
}
