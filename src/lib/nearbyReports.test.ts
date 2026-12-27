import test from 'node:test'
import assert from 'node:assert/strict'
import { NEARBY_LIMIT, NEARBY_RADIUS_METERS, nearestReport, nearbyReports } from './nearbyReports.ts'
import type { Report } from './types.ts'

const origin = { lat: 35.68, lng: 139.76 }
// ~0.009° of latitude is ~1km, so 0.008 is inside and 0.02 is outside.
// The reports handed to nearbyReports are typed Report[]; the fixtures here omit
// fields on purpose (a malformed point must be dropped, not crash), so cast.
const at = (latOffset: number, extra: Record<string, unknown> = {}) => ({ report_type: 'road', lat: origin.lat + latOffset, lng: origin.lng, ...extra }) as unknown as Report

test('nearby reports are filtered to the 1.2km radius', () => {
  const inner = nearbyReports([at(0.008), at(0.02)], origin)
  assert.equal(NEARBY_RADIUS_METERS, 1200)
  assert.equal(inner.length, 1)
  assert.ok(inner[0].distance > 800 && inner[0].distance < 1000)
})

test('worst difficulty first, then newest', () => {
  const rows = nearbyReports([
    at(0.001, { difficulty: 1, created_at: '2026-11-20' }),
    at(0.001, { difficulty: 4, created_at: '2026-11-10' }),
    at(0.001, { difficulty: 4, created_at: '2026-11-22' }),
    at(0.001, { difficulty: 0, created_at: '2026-11-23' }),
  ], origin)
  assert.deepEqual(rows.map(({ report }: { report: Report }) => report.created_at), [
    '2026-11-22', '2026-11-10', '2026-11-20', '2026-11-23',
  ])
})

test('information reports come after road reports and keep their place by recency', () => {
  const rows = nearbyReports([
    { report_type: 'information', lat: origin.lat, lng: origin.lng, created_at: '2026-11-23' } as unknown as Report,
    at(0.001, { difficulty: 0, created_at: '2026-11-01' }),
  ], origin)
  assert.deepEqual(rows.map(({ report }: { report: Report }) => report.report_type), ['road', 'information'])
})

test('nearest report ignores the radius and reports the distance past it', () => {
  const nearest = nearestReport([at(0.02), at(0.05)], origin)
  assert.ok(nearest)
  assert.ok(nearest.distance > NEARBY_RADIUS_METERS)
  assert.ok(nearest.distance > 2000 && nearest.distance < 2400)
  assert.equal(nearestReport([at(0.02), at(0.008)], origin)?.distance, nearbyReports([at(0.02), at(0.008)], origin)[0].distance)
})

test('nearest report: empty list and null origin give null, malformed points are skipped', () => {
  assert.equal(nearestReport([], origin), null)
  assert.equal(nearestReport([at(0.001)], null), null)
  const only = nearestReport([{ report_type: 'road', lat: 'x', lng: null } as unknown as Report, at(0.03)], origin)
  assert.ok(only)
  assert.ok(only.distance > 3000)
  assert.equal(nearestReport([{ report_type: 'road', lat: 'x', lng: null } as unknown as Report], origin), null)
})

test('nearest report treats information reports like any other and prefers start_lat/start_lng', () => {
  // info sits 0.001 (~111m) away; road's start point sits 0.0005 (~55m) away
  // while its fallback lat is 0.01 away, so only the start_* preference picks road.
  const info = { report_type: 'information', lat: origin.lat + 0.001, lng: origin.lng, title: '駐輪場' } as unknown as Report
  const road = at(0.01, { start_lat: origin.lat + 0.0005, start_lng: origin.lng })
  assert.equal(nearestReport([info, road], origin)?.report, road)
  assert.equal(nearestReport([road, info], origin)?.report, road)
})

test('the list is capped and malformed points are dropped', () => {
  const many = Array.from({ length: NEARBY_LIMIT + 5 }, (_, index) => at(0.001, { difficulty: 2, created_at: `2026-11-${String(index + 1).padStart(2, '0')}` }))
  const rows = nearbyReports([...many, { report_type: 'road', lat: 'x', lng: null } as unknown as Report], origin)
  assert.equal(rows.length, NEARBY_LIMIT)
  assert.equal(nearbyReports([at(0.001)], null).length, 0)
})
