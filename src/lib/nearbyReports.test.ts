import test from 'node:test'
import assert from 'node:assert/strict'
import { NEARBY_LIMIT, NEARBY_RADIUS_METERS, nearbyReports } from './nearbyReports.ts'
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

test('the list is capped and malformed points are dropped', () => {
  const many = Array.from({ length: NEARBY_LIMIT + 5 }, (_, index) => at(0.001, { difficulty: 2, created_at: `2026-11-${String(index + 1).padStart(2, '0')}` }))
  const rows = nearbyReports([...many, { report_type: 'road', lat: 'x', lng: null } as unknown as Report], origin)
  assert.equal(rows.length, NEARBY_LIMIT)
  assert.equal(nearbyReports([at(0.001)], null).length, 0)
})
