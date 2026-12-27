import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cutPolyline,
  defaultSegment,
  distanceToPolylineMeters,
  nearestRoadCandidate,
  projectOnPolyline,
  reactionClusterCells,
  segmentFromDrag,
  segmentLengthMeters,
  DEFAULT_SEGMENT_METERS,
  ROAD_SNAP_MAX_METERS,
} from './roadSegment.ts'
import { pathDistanceMeters } from './distance.ts'
import { MIN_REACTION_METERS, MAX_REACTION_METERS, MAX_REACTION_POINTS, type ReactionGroup } from './reactions.ts'

// A straight north-south "road" of 1km (0.009° lat ≈ 1000m), with a bend in
// the middle so interior-vertex handling is exercised.
const ROAD: [number, number][] = [
  [35.0000, 139.0000],
  [35.0045, 139.0002], // bend ~500m in
  [35.0090, 139.0000], // 1km total
]

test('projectOnPolyline: projects onto the middle of a segment with along-distance', () => {
  const straight: [number, number][] = [[35.0, 139.0], [35.01, 139.0]]
  const p = projectOnPolyline([35.0020, 139.0], straight)!
  assert.ok(Math.abs(p.distanceMeters) < 1)
  // 0.0020° lat ≈ 222m along the line
  assert.ok(p.alongMeters > 210 && p.alongMeters < 235, `along=${p.alongMeters}`)
})

test('projectOnPolyline: clamps to the line ends', () => {
  const before = projectOnPolyline([34.9990, 139.0000], ROAD)!
  assert.equal(before.alongMeters, 0)
  assert.ok(Math.abs(before.point[0] - 35.0) < 1e-9)
  const after = projectOnPolyline([35.0100, 139.0000], ROAD)!
  assert.ok(Math.abs(after.alongMeters - pathDistanceMeters(ROAD)) < 1e-6)
})

test('projectOnPolyline: short/invalid line returns null', () => {
  assert.equal(projectOnPolyline([35, 139], []), null)
  assert.equal(projectOnPolyline([35, 139], [[35, 139]]), null)
})

test('distanceToPolylineMeters: perpendicular offset in metres', () => {
  // 0.0001° lng at lat 35 ≈ 9.1m east of the road
  const d = distanceToPolylineMeters([35.0045, 139.0002 + 0.0001], ROAD)
  assert.ok(d > 8 && d < 11, `d=${d}`)
})

test('nearestRoadCandidate: picks the closest road and enforces the 50m cap', () => {
  const near: [number, number][] = [[35.0, 139.0], [35.001, 139.0]]
  const far: [number, number][] = [[35.0, 139.001], [35.001, 139.001]] // ~91m east
  const point: [number, number] = [35.0005, 139.0]
  const hit = nearestRoadCandidate(point, [{ geometry: far }, { geometry: near }])!
  assert.equal(hit.candidate.geometry, near)
  assert.ok(hit.projection.distanceMeters < 1)
  // 60m+ away from every candidate → null
  assert.equal(nearestRoadCandidate([35.0005, 139.0007], [{ geometry: near }], ROAD_SNAP_MAX_METERS), null)
})

test('cutPolyline: cuts a middle stretch and follows the bend', () => {
  const total = pathDistanceMeters(ROAD)
  const cut = cutPolyline(ROAD, total / 4, (3 * total) / 4)
  assert.ok(cut.length >= 3) // both cut points + the bend vertex inside
  assert.ok(Math.abs(segmentLengthMeters(cut) - total / 2) < 5, `len=${segmentLengthMeters(cut)}`)
  // the bend vertex is part of the cut (no straight line across it)
  assert.ok(cut.some(([lat, lng]) => Math.abs(lat - 35.0045) < 1e-9 && Math.abs(lng - 139.0002) < 1e-9))
})

test('cutPolyline: order-independent and clamped to the line', () => {
  const total = pathDistanceMeters(ROAD)
  assert.deepEqual(cutPolyline(ROAD, 100, 300), cutPolyline(ROAD, 300, 100))
  const whole = cutPolyline(ROAD, -50, 99999)
  assert.ok(Math.abs(segmentLengthMeters(whole) - total) < 1e-6)
})

test('defaultSegment: ~200m centred on the press, clamped at line ends', () => {
  const mid = projectOnPolyline([35.0045, 139.0002], ROAD)!
  const seg = defaultSegment(ROAD, mid)
  assert.ok(Math.abs(segmentLengthMeters(seg) - DEFAULT_SEGMENT_METERS) < 5, `len=${segmentLengthMeters(seg)}`)
  const atStart = projectOnPolyline([35.0, 139.0], ROAD)!
  const edge = defaultSegment(ROAD, atStart)
  // clamped to the line start: still ~200m, not 200m centred off the end
  assert.ok(Math.abs(segmentLengthMeters(edge) - DEFAULT_SEGMENT_METERS) < 5)
  assert.ok(Math.abs(edge[0][0] - 35.0) < 1e-9)
})

test('segmentFromDrag: drag selects the stretch between the two projections', () => {
  const total = pathDistanceMeters(ROAD)
  const start = projectOnPolyline([35.0010, 139.0], ROAD)!
  const end = projectOnPolyline([35.0060, 139.0], ROAD)!
  const seg = segmentFromDrag(ROAD, start, end)
  const span = Math.abs(end.alongMeters - start.alongMeters)
  assert.ok(Math.abs(segmentLengthMeters(seg) - span) < 5, `len=${segmentLengthMeters(seg)} span=${span}`)
})

test('segmentFromDrag: direction does not matter; short drag falls back to default; long drag clamps to 2km', () => {
  const total = pathDistanceMeters(ROAD)
  const start = projectOnPolyline([35.0010, 139.0], ROAD)!
  const end = projectOnPolyline([35.0060, 139.0], ROAD)!
  const a = segmentFromDrag(ROAD, start, end)
  const b = segmentFromDrag(ROAD, end, start)
  assert.deepEqual(a, b)
  // 5m drag → default ~200m
  const tiny = segmentFromDrag(ROAD, start, projectOnPolyline([35.00105, 139.0], ROAD)!)
  assert.ok(Math.abs(segmentLengthMeters(tiny) - DEFAULT_SEGMENT_METERS) < 5)
  // long road: 3km line, drag across all of it → clamped to MAX_REACTION_METERS
  const longRoad: [number, number][] = [[35.0, 139.0], [35.03, 139.0]] // ~3.3km
  const s = projectOnPolyline([35.0, 139.0], longRoad)!
  const e = projectOnPolyline([35.03, 139.0], longRoad)!
  const clamped = segmentFromDrag(longRoad, s, e)
  assert.ok(segmentLengthMeters(clamped) <= MAX_REACTION_METERS + 1)
  assert.ok(segmentLengthMeters(clamped) >= MAX_REACTION_METERS - 5)
  assert.ok(segmentLengthMeters(clamped) >= MIN_REACTION_METERS)
})

test('segmentFromDrag/defaultSegment: 密なポリライン(2kmに500点)はMAX_REACTION_POINTS以下に間引かれ、長さは20m〜2kmに収まる', () => {
  // 約2kmの蛇行する道路を500点で表現（タイル道路ジオメトリが密な曲線のケース）。
  const denseRoad: [number, number][] = []
  const points = 500
  for (let i = 0; i < points; i++) {
    denseRoad.push([35.0 + 0.018 * (i / (points - 1)), 139.0 + 0.0005 * Math.sin(i / 50)])
  }
  const total = pathDistanceMeters(denseRoad)
  assert.ok(total > 1900 && total < 2100, `total=${total}`)
  // 全区間ドラッグ → 2kmにクランプされ、点数は上限以下に間引かれる
  const start = projectOnPolyline(denseRoad[0], denseRoad)!
  const end = projectOnPolyline(denseRoad[points - 1], denseRoad)!
  const seg = segmentFromDrag(denseRoad, start, end)
  assert.ok(seg.length <= MAX_REACTION_POINTS, `points=${seg.length}`)
  assert.ok(seg.length >= 2, '両端は保持される')
  assert.deepEqual(seg[0], denseRoad[0])
  const len = segmentLengthMeters(seg)
  assert.ok(len >= MIN_REACTION_METERS && len <= MAX_REACTION_METERS + 1, `len=${len}`)
  // デフォルト区間も上限以下で、長さレンジ内に収まる
  const mid = projectOnPolyline([35.009, 139.0], denseRoad)!
  const def = defaultSegment(denseRoad, mid)
  assert.ok(def.length <= MAX_REACTION_POINTS, `points=${def.length}`)
  const defLen = segmentLengthMeters(def)
  assert.ok(defLen >= MIN_REACTION_METERS && defLen <= MAX_REACTION_METERS, `len=${defLen}`)
  // 間引きは元の頂点の部分集合をほぼ等間隔に選ぶので、形状は大きく崩れない
  // （曲線の振れ幅 0.0005° ≒ 45m に対し、間引き後も中央付近の振れが残る）
  const midIndex = Math.floor(seg.length / 2)
  assert.ok(Math.abs(seg[midIndex][1] - 139.0) < 0.001, `lng=${seg[midIndex][1]}`)
})

test('reactionClusterCells: 👍 groups aggregate per ~1.1km cell; ✗ excluded', () => {
  const group = (emoji: string, lat: number, lng: number, count: number): ReactionGroup => ({
    segment_key: `r1:${lat}:${lng}`, emoji, geometry: [[lat, lng], [lat + 0.001, lng]],
    center_lat: lat, center_lng: lng, count, recent_count: count,
  })
  const cells = reactionClusterCells([
    group('good', 35.001, 139.001, 2),
    group('good', 35.002, 139.002, 3), // same 0.01° cell
    group('good', 35.5, 139.5, 1), // far cell
    group('blocked', 35.001, 139.001, 9), // ✗ never counts
  ])
  assert.equal(cells.length, 2)
  const near = cells.find((c) => c.count === 5)!
  assert.ok(near)
  assert.ok(Math.abs(near.lat - 35.0015) < 1e-9)
  assert.ok(near.radius > 7 && near.radius <= 22)
  assert.ok(cells.every((c) => c.count !== 9))
})
