import test from 'node:test'
import assert from 'node:assert/strict'
import { pathDistanceMeters } from './distance.js'
import { aggregateReports } from './reportAggregation.js'
import { rankRouteCandidates, scoreRoute } from './routeScoring.js'

const routePoints = [[35, 139], [35, 139.001]]

function route(points = routePoints) {
  return { points, distance: pathDistanceMeters(points), duration: 60 }
}

function report(id, difficulty, points = routePoints, extras = {}) {
  return { id, report_type: 'road', difficulty, confirmation_count: 3, road_geometry: points, ...extras }
}

test('route scoring leaves unrelated, information, and unused reports out', () => {
  const scored = scoreRoute(route(), [
    report('far', 3, [[35.01, 139], [35.01, 139.001]]),
    { id: 'info', report_type: 'information', difficulty: 4, road_geometry: routePoints },
    report('unused', 3, routePoints, { road_geometry: { points: routePoints, usage_label: 'unused' } }),
  ])
  assert.equal(scored.score, scored.distance)
  assert.equal(scored.matchedReports, 0)
})

test('route scoring applies a confirmed penalty once per overlapping cell', () => {
  const once = scoreRoute(route(), [report('steep', 3)])
  const twice = scoreRoute(route(), [report('steep-1', 3), report('steep-2', 3)])
  assert.ok(once.affectedMeters[3] > 80)
  assert.equal(once.riskPenalty, once.affectedMeters[3] * 8)
  assert.equal(twice.riskPenalty, once.riskPenalty)
})

test('a crossing closure does not block but an overlapping closure does', () => {
  const crossing = report('crossing', 4, [[34.9995, 139.0005], [35.0005, 139.0005]])
  const closure = report('closure', 4)
  assert.equal(scoreRoute(route(), [crossing]).blocked, false)
  assert.equal(scoreRoute(route(), [closure]).blocked, true)
  assert.equal(rankRouteCandidates([route(), route([[35, 139], [35.001, 139]])], [closure])[0].blocked, false)
})

test('a short shared portion of a longer closure still blocks the route', () => {
  const longClosure = report('long-closure', 4, [[35, 139], [35, 139.005]])
  assert.equal(scoreRoute(route(), [longClosure]).blocked, true)
})

test('a legacy road without geometry still contributes its closure', () => {
  const legacyClosure = { id: 'legacy-closure', report_type: 'road', difficulty: 4, confirmation_count: 3, start_lat: 35, start_lng: 139, end_lat: 35, end_lng: 139.001, road_geometry: null }
  assert.equal(scoreRoute(route(), [legacyClosure]).blocked, true)
})

test('ranking ignores a superseded closure but blocks a currently reported closure', () => {
  const day = 24 * 60 * 60 * 1000
  const dated = (id, difficulty, daysAgo) => report(id, difficulty, routePoints, {
    created_at: new Date(Date.now() - daysAgo * day).toISOString(),
  })
  const oldClosure = dated('old-closure', 4, 60)
  const openReports = [dated('open-1', 0, 2), dated('open-2', 0, 1)]
  const direct = route()
  const detour = route([[35, 139], [35.001, 139], [35.001, 139.001], [35, 139.001]])
  const reports = [oldClosure, ...openReports]

  const aggregation = aggregateReports(reports)
  assert.equal(aggregation.aggregatedReports[0].difficulty, 0)
  assert.deepEqual(aggregation.effectiveReports.map(({ id }) => id).sort(), ['open-1', 'open-2'])
  assert.equal(scoreRoute(direct, reports).blocked, true)
  const ranked = rankRouteCandidates([detour, direct], reports)
  assert.equal(ranked[0].distance, direct.distance)
  assert.equal(ranked[0].blocked, false)

  const withActiveClosure = [...reports, dated('active-closure', 4, 0)]
  const activeRanking = rankRouteCandidates([direct, detour], withActiveClosure)
  assert.equal(activeRanking.find(({ distance }) => distance === direct.distance).blocked, true)
  assert.equal(activeRanking[0].distance, detour.distance)
})

test('shopping profile avoids rough, steep, and narrow roads even when the safer detour is longer', () => {
  const direct = route(routePoints)
  const detour = route([[35, 139], [35.0005, 139], [35.0005, 139.001], [35, 139.001]])
  for (const category of ['rough_surface', 'steep', 'narrow']) {
    const reports = [report(category, 1, routePoints, { category })]
    assert.equal(rankRouteCandidates([detour, direct], reports)[0].distance, direct.distance)
    assert.equal(rankRouteCandidates([detour, direct], reports, 'standard')[0].distance, direct.distance)
    assert.equal(rankRouteCandidates([detour, direct], reports, 'shopping')[0].distance, detour.distance)
    assert.equal(rankRouteCandidates([detour, direct], [report('closed', 4, routePoints, { category: 'closed' })], 'shopping').find((candidate) => candidate.distance === direct.distance).blocked, true)
  }
})
