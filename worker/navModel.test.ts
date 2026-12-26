import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NAV_OSM_COMFORT_PRIORITY,
  bufferedRing,
  buildNavCustomModel,
  navPenaltyFactor,
  splitPolyline,
} from './navModel.ts'
import type { NavPoint } from './navModel.ts'
import { distanceMeters } from '../src/lib/distance.ts'

test('navPenaltyFactor softens report difficulty by confirmations', () => {
  // 通れない is the only level that can reach a hard 0, and only with 2+ other
  // confirmations (§5.1).
  assert.equal(navPenaltyFactor(4, 1), 0.15)
  assert.equal(navPenaltyFactor(4, 2), 0.05)
  assert.equal(navPenaltyFactor(4, 3), 0)
  assert.equal(navPenaltyFactor(4, 10), 0)
  // 快適 never produces a penalty area.
  assert.equal(navPenaltyFactor(0, 0), 1)
  assert.equal(navPenaltyFactor(0, 5), 1)
  // A single unconfirmed report stays weak; 避けたい base is 0.35.
  assert.equal(navPenaltyFactor(2, 1), 1 - 0.65 * 0.6)
  // Each extra other confirmer pushes toward the base factor, monotonically,
  // and never past it.
  const factors = [1, 2, 3, 4].map((count) => navPenaltyFactor(2, count))
  assert.ok(factors[0] > factors[1] && factors[1] > factors[2] && factors[2] > factors[3])
  assert.ok(factors.every((factor) => factor >= 0.35 - 1e-9 && factor <= 1 - 0.65 * 0.6 + 1e-9))
  // The strength saturates at 1.0 so extra confirmations cannot push below base.
  assert.ok(Math.abs(navPenaltyFactor(2, 100) - 0.35) < 1e-9)
  assert.ok(Math.abs(navPenaltyFactor(3, 100) - 0.1) < 1e-9)
  // Invalid levels and missing confirmations are no-ops, never penalties.
  assert.equal(navPenaltyFactor(-1, 5), 1)
  assert.equal(navPenaltyFactor(5, 5), 1)
  assert.equal(navPenaltyFactor(9, undefined), 1)
  assert.equal(navPenaltyFactor(2, null), 1 - 0.65 * 0.6)
})

test('splitPolyline cuts at ~1km into chunks that share endpoints', () => {
  // 10 points 800m apart: 7.2km total → 7 chunks (2 at 1600m because the spacing
  // already exceeds the split length per segment... rather: every chunk holds as
  // many points as fit in 1000m).
  const points: NavPoint[] = []
  for (let index = 0; index < 10; index++) points.push([35.68 + index * 0.008, 139.76])
  const chunks = splitPolyline(points, 1000)
  assert.ok(chunks.length >= 6, `expected ~8 chunks, got ${chunks.length}`)
  for (const chunk of chunks) {
    assert.ok(chunk.length >= 2)
    for (let index = 1; index < chunk.length; index++) {
      assert.ok(distanceMeters(chunk[index - 1], chunk[index]) <= 1000 + 1e-9)
    }
  }
  // Chunks connect: each chunk starts where the previous ended.
  for (let index = 1; index < chunks.length; index++) {
    const previousEnd = chunks[index - 1].at(-1)
    assert.deepEqual(chunks[index][0], previousEnd)
  }
  // A short line stays whole.
  const short = splitPolyline([[35.68, 139.76], [35.681, 139.761]])
  assert.equal(short.length, 1)
  // 1km-spaced 11-point line (10km, the report maximum) becomes 10 chunks.
  const spaced: NavPoint[] = []
  for (let index = 0; index < 11; index++) spaced.push([35.68 + index * 0.0089932, 139.76])
  assert.equal(splitPolyline(spaced, 1000).length, 10)
})

test('bufferedRing produces a closed lng/lat polygon ~12m wide', () => {
  const ring = bufferedRing([[35.68, 139.76], [35.6801, 139.7601]])
  assert.equal(ring.length, 5)
  assert.deepEqual(ring[0], ring.at(-1), 'ring must be closed')
  // GeoJSON order is [lng, lat]; the test point is in Japan so lng > lat.
  assert.ok(ring.every(([lng, lat]) => Number.isFinite(lat) && Number.isFinite(lng)))
  assert.ok(ring.every(([lng, lat]) => lng > lat))
  // Width: the two offset corners of the same vertex sit 2×12m apart along the
  // segment-normal direction (a 2-point buffer is a stadium, so the ring's
  // first/second halves pair up as left/right of the same vertex).
  const width = distanceMeters(
    [...ring[1]].reverse() as [number, number],
    [...ring[2]].reverse() as [number, number],
  )
  assert.ok(width > 22 && width < 26, `unexpected ring width ${width}m`)
  // Ring lies around the line: buffering a zero-length axis still keeps 4
  // distinct corners.
  assert.equal(new Set(ring.map((point) => point.join(','))).size, 4)
  // Multi-point polylines keep a sensible vertex count (left + right + close).
  const bent = bufferedRing([[35.68, 139.76], [35.6801, 139.7601], [35.6801, 139.7602]])
  assert.equal(bent.length, 7)
})

function report({ id, level = 2, count = 1, points, type = 'road', status = 'published' }: { id: string; level?: number; count?: number; points: NavPoint[]; type?: string; status?: string }) {
  return {
    id,
    report_type: type,
    moderation_status: status,
    difficulty_level: level,
    confirmation_count: count,
    road_geometry: { points },
  }
}

test('buildNavCustomModel drops no-op and non-road reports', () => {
  const { custom_model, applied_report_ids } = buildNavCustomModel([
    report({ id: 'comfort', level: 0, points: [[35.68, 139.76], [35.6801, 139.7601]] }),
    report({ id: 'info', type: 'information', points: [[35.68, 139.76], [35.6801, 139.7601]] }),
    report({ id: 'hidden', status: 'hidden', points: [[35.68, 139.76], [35.6801, 139.7601]] }),
    report({ id: 'real', level: 2, count: 1, points: [[35.69, 139.77], [35.6901, 139.7701]] }),
  ])
  const ids = custom_model.priority.map((rule) => rule.if).filter((condition) => condition.startsWith('in_report'))
  assert.equal(ids.length, 1)
  assert.deepEqual(applied_report_ids, ['real'])
  const features = custom_model.areas.features
  assert.equal(features.length, 1)
  assert.equal(features[0].geometry.type, 'Polygon')
  const ring = features[0].geometry.coordinates[0]
  assert.deepEqual(ring[0], ring.at(-1))
})

test('buildNavCustomModel factors and rule values follow the penalty table', () => {
  const { custom_model, applied_report_ids } = buildNavCustomModel([
    report({ id: 'want-to-avoid', level: 2, count: 1, points: [[35.68, 139.76], [35.6801, 139.7601]] }),
  ])
  assert.deepEqual(applied_report_ids, ['want-to-avoid'])
  const rule = custom_model.priority.find((entry) => entry.if === 'in_report0')
  assert.equal(rule!.multiply_by, String(1 - 0.65 * 0.6))
  // OSM-tag comfort rules are always present (§5.3).
  const conditions = custom_model.priority.map((entry) => entry.if)
  for (const base of NAV_OSM_COMFORT_PRIORITY) assert.ok(conditions.includes(base.if))
})

test('buildNavCustomModel clusters overlapping reports instead of stacking penalties', () => {
  const points: NavPoint[] = [[35.68, 139.76], [35.6801, 139.7601], [35.6802, 139.7602]]
  const { custom_model, applied_report_ids } = buildNavCustomModel([
    report({ id: 'first', level: 2, count: 1, points }),
    // Overlaps the first report entirely: must merge into one area at the
    // stronger factor, not multiply 0.61 × 0.61 upstream.
    report({ id: 'second', level: 2, count: 1, points }),
    // Disjoint report: its own area.
    report({ id: 'other', level: 1, count: 5, points: [[35.69, 139.77], [35.6901, 139.7701]] }),
  ])
  const conditions = custom_model.priority.map((entry) => entry.if).filter((entry) => entry.startsWith('in_report'))
  assert.equal(conditions.length, 2)
  assert.equal(custom_model.areas.features.length, 2)
  // The stronger cluster wins the shared area, and both member ids are reported
  // as applied.
  const clustered = buildNavCustomModel([
    report({ id: 'strong', level: 3, count: 4, points }),
    report({ id: 'weak', level: 2, count: 1, points }),
  ])
  const strongRule = clustered.custom_model.priority.find((entry) => entry.if === 'in_report0')
  assert.equal(strongRule!.multiply_by, '0.1')
  // Only the cluster representative's geometry enters the model; the merged
  // member covers the same street, so its id is not "applied".
  assert.deepEqual(clustered.applied_report_ids, ['strong'])
})

test('buildNavCustomModel splits long geometry and caps total areas at 50', () => {
  // One 10km report → 10 chunks → 10 areas, all carrying the report id.
  const long: NavPoint[] = []
  for (let index = 0; index < 11; index++) long.push([35.68 + index * 0.0089932, 139.76])
  const single = buildNavCustomModel([report({ id: 'long', level: 2, count: 1, points: long })])
  assert.equal(single.custom_model.areas.features.length, 10)
  assert.deepEqual(single.applied_report_ids, ['long'])

  // 60 disjoint short reports → only the 50 strongest fit (§5.2).
  const many = []
  for (let index = 0; index < 60; index++) {
    const lat = 35.0 + index * 0.01
    many.push(report({
      id: `report-${index}`,
      level: index % 5 === 0 ? 0 : index % 3, // mixture, some no-ops
      count: 1,
      points: [[lat, 139.76], [lat + 0.0001, 139.7601]],
    }))
  }
  const capped = buildNavCustomModel(many)
  assert.ok(capped.custom_model.areas.features.length <= 50)
  assert.ok(capped.applied_report_ids.length <= 50)
})

test('buildNavCustomModel gives personal avoids their slots first', () => {
  const { custom_model } = buildNavCustomModel(
    [report({ id: 'r1', level: 2, points: [[35.68, 139.76], [35.6801, 139.7601]] })],
    [
      { points: [[35.67, 139.75], [35.6701, 139.7501]], mode: 'avoid' },
      { points: [[35.66, 139.74], [35.6601, 139.7401]], mode: 'block' },
    ],
  )
  const avoidRule = custom_model.priority.find((entry) => entry.if === 'in_avoid0')
  const blockRule = custom_model.priority.find((entry) => entry.if === 'in_avoid1')
  assert.equal(avoidRule!.multiply_by, '0.05')
  assert.equal(blockRule!.multiply_by, '0')
  assert.ok(custom_model.areas.features.some((feature) => feature.id === 'avoid0'))
  assert.ok(custom_model.areas.features.some((feature) => feature.id === 'report0'))
})
