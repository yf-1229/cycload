import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { distanceMeters } from '../src/lib/distance.ts'
import { buildOsrmNavPath, maneuverSign, selectOsrmRoute } from './navOsrm.ts'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/nav-osrm-kanto.json', import.meta.url), 'utf8')) as Record<string, { routes: { geometry: { coordinates: [number, number][] } }[] }>

test('maneuver signs map onto the values nav-core turnText understands', () => {
  // Straight / side turns.
  assert.equal(maneuverSign('depart', null), 0)
  assert.equal(maneuverSign('arrive', null), 4)
  assert.equal(maneuverSign('turn', 'straight'), 0)
  assert.equal(maneuverSign('turn', 'slight left'), -1)
  assert.equal(maneuverSign('turn', 'left'), -2)
  assert.equal(maneuverSign('turn', 'sharp left'), -3)
  assert.equal(maneuverSign('turn', 'slight right'), 1)
  assert.equal(maneuverSign('turn', 'right'), 2)
  assert.equal(maneuverSign('turn', 'sharp right'), 3)
  // U-turn has no nav-core phrase; 急左折 is the documented approximation.
  assert.equal(maneuverSign('turn', 'uturn'), -3)
  assert.equal(maneuverSign('continue', 'uturn'), -3)
  // Forks and merges carry a side instead of a turn type.
  assert.equal(maneuverSign('fork', 'left'), -2)
  assert.equal(maneuverSign('fork', 'slight right'), 1)
  assert.equal(maneuverSign('merge', 'slight left'), -1)
  assert.equal(maneuverSign('end of road', 'right'), 2)
  // Roundabouts enter with 6; leaving is straight with the exit road's name.
  assert.equal(maneuverSign('roundabout', null), 6)
  assert.equal(maneuverSign('rotary', null), 6)
  assert.equal(maneuverSign('roundabout turn', null), 6)
  assert.equal(maneuverSign('exit roundabout', 'right'), 0)
  assert.equal(maneuverSign('exit rotary', 'left'), 0)
  // Ramps are straight plus the linked road name.
  assert.equal(maneuverSign('on ramp', 'slight right'), 0)
  assert.equal(maneuverSign('off ramp', 'slight left'), 0)
  // Street-name-only steps.
  assert.equal(maneuverSign('new name', null), 0)
  assert.equal(maneuverSign('notification', 'straight'), 0)
  // Outside the table.
  assert.equal(maneuverSign('teleport', 'up'), null)
})

test('OSRM steps become GraphHopper-shaped instructions with point intervals', () => {
  const route = {
    distance: 100,
    duration: 62.5,
    geometry: {
      type: 'LineString',
      coordinates: [
        [139.760, 35.680], [139.761, 35.680], [139.762, 35.681],
        [139.763, 35.681], [139.764, 35.682],
      ],
    },
    legs: [{
      steps: [
        { name: '', ref: null, distance: 20, maneuver: { type: 'depart', modifier: null, location: [139.760, 35.680] } },
        { name: '左折通り', distance: 30, maneuver: { type: 'turn', modifier: 'left', location: [139.761, 35.680] } },
        { name: '', ref: '246', distance: 25, maneuver: { type: 'on ramp', modifier: 'slight right', location: [139.762, 35.681] } },
        { name: '環状道路', ref: null, distance: 25, maneuver: { type: 'roundabout', modifier: null, location: [139.763, 35.681] } },
        { name: '', ref: null, distance: 0, maneuver: { type: 'arrive', modifier: null, location: [139.764, 35.682] } },
      ],
    }],
  }
  const path = buildOsrmNavPath(route, { warn: () => assert.fail('known maneuvers must not warn') })
  assert.deepEqual(path.points.coordinates, route.geometry.coordinates)
  assert.equal(path.distance, 100)
  assert.equal(path.time, 62500)
  assert.deepEqual(path.instructions.map((instruction) => instruction.sign), [0, -2, 0, 6, 4])
  assert.deepEqual(path.instructions.map((instruction) => instruction.street_name), [null, '左折通り', '246', '環状道路', null])
  assert.deepEqual(path.instructions.map((instruction) => instruction.distance), [20, 30, 25, 25, 0])
  assert.deepEqual(path.instructions.map((instruction) => instruction.interval[0]), [0, 1, 2, 3, 4])
  assert.equal(path.instructions.at(-1)!.interval[1], 4, 'the last interval ends at the last point')
})

test('unknown maneuvers fall back to straight and log the raw values', () => {
  const warnings: { type?: unknown; modifier?: unknown; name?: unknown }[] = []
  const route = {
    distance: 50,
    duration: 10,
    geometry: { type: 'LineString', coordinates: [[139.760, 35.680], [139.761, 35.680]] },
    legs: [{
      steps: [
        { name: '', ref: null, distance: 50, maneuver: { type: 'depart', modifier: null, location: [139.760, 35.680] } },
        { name: '謎通り', distance: 0, maneuver: { type: 'teleport', modifier: 'up', location: [139.761, 35.680] } },
      ],
    }],
  }
  const path = buildOsrmNavPath(route, { warn: (line) => warnings.push(JSON.parse(line)) })
  assert.deepEqual(path.instructions.map((instruction) => instruction.sign), [0, 0])
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].type, 'teleport')
  assert.equal(warnings[0].modifier, 'up')
  assert.equal(warnings[0].name, '謎通り')
})

// A report placed on one alternative must move the choice to the other one.
// The three fixtures are real Kanto requests captured from the FOSSGIS bike
// server (Tokyo Station → Kichijoji / Kawasaki / Funabashi, 2 alternatives
// each, geometry decimated to 120 points for size).
function farPointFrom(candidatePoints: [number, number][], otherPoints: [number, number][], minMeters = 500) {
  for (let index = 0; index + 1 < candidatePoints.length; index++) {
    const point = candidatePoints[index]
    const distance = Math.min(...otherPoints.map((other: [number, number]) => distanceMeters(point, other)))
    if (distance > minMeters) return [point, candidatePoints[index + 1]]
  }
  return null
}

for (const [name, kanto] of Object.entries(fixture)) {
  test(`real Kanto case ${name}: a report on alternative 1 selects alternative 2`, () => {
    const first = kanto.routes[0].geometry.coordinates
    const second = kanto.routes[1].geometry.coordinates
    const segment = farPointFrom(first, second)
    assert.ok(segment, `${name}: the alternatives must diverge by more than 500m`)
    const report = {
      id: `report-${name}`,
      difficulty: 2,
      road_geometry: { points: [segment[0].slice().reverse(), segment[1].slice().reverse()] },
    }
    const { selected, applied_report_ids, overLimit } = selectOsrmRoute(kanto.routes, [report], [], { warn: () => {} })
    assert.equal(overLimit, 0)
    assert.equal(selected!.route, kanto.routes[1], `${name}: the report-free alternative must win`)
    assert.deepEqual(applied_report_ids, [report.id])
    assert.ok(selected!.overlaps.length === 0, `${name}: the winning line must not overlap the report`)
  })
}

test('personal avoid and block steer the choice away from a crossing alternative', () => {
  const kanto = fixture.kichijoji
  const first = kanto.routes[0].geometry.coordinates
  const second = kanto.routes[1].geometry.coordinates
  const segment = farPointFrom(first, second)
  assert.ok(segment)
  const points = [segment[0].slice().reverse(), segment[1].slice().reverse()]
  for (const mode of ['avoid', 'block']) {
    const { selected } = selectOsrmRoute(kanto.routes, [], [{ points, mode }], { warn: () => {} })
    assert.equal(selected!.route, kanto.routes[1], `${mode} must reject the crossing alternative`)
  }
})

test('alternatives beyond the 50km cap are counted, not selected', () => {
  const routes = [
    { distance: 60000, duration: 1, geometry: { type: 'LineString', coordinates: [[139.76, 35.68], [139.77, 35.69]] } },
    { distance: 61000, duration: 1, geometry: { type: 'LineString', coordinates: [[139.76, 35.68], [139.78, 35.69]] } },
  ]
  const { selected, overLimit } = selectOsrmRoute(routes, [], [], { warn: () => {} })
  assert.equal(selected, null)
  assert.equal(overLimit, 2)
})
