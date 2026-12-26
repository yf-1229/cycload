import test from 'node:test'
import assert from 'node:assert/strict'
import { arterialRatioFromSteps, arterialLabel, overlappingRoadReports, scoreCandidate, rankCandidates, referenceCoverage } from './routeScoring.ts'
import type { ReferenceRoute, Report } from './types.ts'

test('arterial share is the ref-bearing distance over total step distance', () => {
  const steps = [
    { ref: '246', distance: 600 },
    { ref: '', distance: 400 },
  ]
  assert.equal(arterialRatioFromSteps(steps), 0.6)
  assert.equal(arterialLabel(0.6), '60%')
})

test('arterial share is null without usable steps', () => {
  assert.equal(arterialRatioFromSteps([]), null)
  assert.equal(arterialRatioFromSteps([{ ref: '', distance: 0 }]), null)
  assert.equal(arterialLabel(null), '不明')
})

test('information reports never penalize a candidate', () => {
  const line: [number, number][] = [[35, 139], [35.001, 139]]
  // The report fixtures omit fields the Report type requires; they exercise the
  // scoring of partial reports, so cast.
  const reports = [{ id: 'info', report_type: 'information', difficulty: 2, road_geometry: { points: line } }] as unknown as Report[]
  assert.deepEqual(overlappingRoadReports(line, reports), [])
  assert.equal(scoreCandidate({ points: line, steps: [], distance: 100 }, reports).penalty, 0)
})

test('an identical road line overlaps while a distant line does not', () => {
  const line: [number, number][] = [[35, 139], [35.001, 139]]
  const far: [number, number][] = [[36, 140], [36.001, 140]]
  const reports = [{ id: 'r1', report_type: 'road', difficulty: 2, road_geometry: { points: line } }] as unknown as Report[]
  assert.equal(overlappingRoadReports(line, reports).length, 1)
  assert.equal(overlappingRoadReports(far, reports).length, 0)
})

test('recommended ranks by penalty then distance', () => {
  const bad = { points: [[35, 139], [35.001, 139]], steps: [], distance: 100 }
  const good = { points: [[36, 140], [36.001, 140]], steps: [], distance: 5000 }
  const reports = [{ id: 'r1', report_type: 'road', difficulty: 2, road_geometry: { points: bad.points } }] as unknown as Report[]
  const ranked = rankCandidates([bad, good], reports, 'recommended')
  assert.equal(ranked[0].points, good.points)
  assert.match(ranked[0].reason, /おすすめ/)
})

test('arterial preference wins on ref share despite a penalty', () => {
  const arterial = { points: [[35, 139], [35.001, 139]], steps: [{ ref: '246', distance: 100 }], distance: 100 }
  const quiet = { points: [[36, 140], [36.001, 140]], steps: [{ ref: '', distance: 100 }], distance: 100 }
  const reports = [{ id: 'r1', report_type: 'road', difficulty: 2, road_geometry: { points: arterial.points } }] as unknown as Report[]
  const ranked = rankCandidates([quiet, arterial], reports, 'arterial')
  assert.equal(ranked[0].points, arterial.points)
  const quietRanked = rankCandidates([quiet, arterial], reports, 'quiet')
  assert.equal(quietRanked[0].points, quiet.points)
})

test('a closed-road overlap sorts last whatever the preference', () => {
  const arterial = { points: [[35, 139], [35.001, 139]], steps: [{ ref: '1', distance: 100 }], distance: 50 }
  const quiet = { points: [[36, 140], [36.001, 140]], steps: [{ ref: '', distance: 100 }], distance: 5000 }
  const reports = [{ id: 'closed', report_type: 'road', difficulty: 4, road_geometry: { points: arterial.points } }] as unknown as Report[]
  for (const preference of ['recommended', 'arterial', 'quiet']) {
    const ranked = rankCandidates([arterial, quiet], reports, preference)
    assert.equal(ranked.at(-1)!.points, arterial.points, preference)
    assert.equal(ranked.at(-1)!.hasClosedOverlap, true)
  }
})

test('reference coverage credits lines near a lane', () => {
  const candidate = [[35, 139], [35.001, 139]]
  const lane = { id: 'osm-1', kind: 'lane', points: [[35, 139.00005], [35.001, 139.00005]] }
  const far = { id: 'osm-2', kind: 'dedicated', points: [[36, 140], [36.001, 140]] }
  const covered = referenceCoverage(candidate, [lane] as unknown as ReferenceRoute[])
  assert.ok(covered.coveredMeters > 100)
  assert.ok(covered.bonus > 0)
  assert.deepEqual(referenceCoverage(candidate, [far] as unknown as ReferenceRoute[]), { coveredMeters: 0, bonus: 0 })
  assert.deepEqual(referenceCoverage(candidate, []), { coveredMeters: 0, bonus: 0 })
})

test('separated infra outranks paint with equal penalty', () => {
  const onTrack = { points: [[35, 139], [35.001, 139]], steps: [], distance: 200 }
  const onShared = { points: [[36, 140], [36.001, 140]], steps: [], distance: 100 }
  const reference = [
    { id: 'osm-t', kind: 'track', points: [[35, 139.00005], [35.001, 139.00005]] },
    { id: 'osm-s', kind: 'shared', points: [[36, 140.00005], [36.001, 140.00005]] },
  ] as unknown as ReferenceRoute[]
  const ranked = rankCandidates([onShared, onTrack], [], 'recommended', reference)
  assert.equal(ranked[0].points, onTrack.points)
  assert.match(ranked[0].reason, /自転車レーン等と約/)
})

test('a lane never outranks avoiding a hazard', () => {
  const hazardous = { points: [[35, 139], [35.001, 139]], steps: [], distance: 100 }
  const safe = { points: [[36, 140], [36.001, 140]], steps: [], distance: 5000 }
  const reports = [{ id: 'r1', report_type: 'road', difficulty: 2, road_geometry: { points: hazardous.points } }] as unknown as Report[]
  const reference = [{ id: 'osm-l', kind: 'lane', points: [[35, 139.00005], [35.001, 139.00005]] }] as unknown as ReferenceRoute[]
  const ranked = rankCandidates([hazardous, safe], reports, 'recommended', reference)
  assert.equal(ranked[0].points, safe.points)
})
