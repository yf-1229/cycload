import test from 'node:test'
import assert from 'node:assert/strict'
import { detourSuggestions, linesWithin, reportsOnRoute, routeReportLevels, routeReportSummary } from './routeSuggest.ts'
import { distanceMeters } from './distance.ts'

// A 2km north–south line through Tokyo. "On the line" means the report comes
// within the 30m corridor or crosses the line outright — the question a rider
// asks, not the cell-overlap question the map uses to cluster reports.
const route = [[35.68, 139.76], [35.698, 139.76]]

function roadReport({ id, difficulty = 4, points, category = 'obstruction' }: { id: string; difficulty?: number; points: [number, number][]; category?: string }) {
  const [start, end] = [points[0], points.at(-1)!]
  return {
    id,
    report_type: 'road',
    difficulty,
    average_difficulty: difficulty,
    category,
    created_at: '2026-09-01T00:00:00Z',
    start_lat: start[0],
    start_lng: start[1],
    end_lat: end[0],
    end_lng: end[1],
    road_geometry: points,
  }
}

const blocked = roadReport({ id: 'blocked', difficulty: 4, points: [[35.688, 139.76], [35.691, 139.76]] })
// Same stretch one level down: 押し歩き is still worth routing around.
const walkOnly = roadReport({ id: 'walk', difficulty: 3, points: [[35.6885, 139.76], [35.6905, 139.76]] })
// A 注意 note on the line: worth showing, not worth a detour.
const caution = roadReport({ id: 'caution', difficulty: 1, points: [[35.693, 139.76], [35.694, 139.76]], category: 'surface' })
// Nowhere near this line.
const elsewhere = roadReport({ id: 'far', difficulty: 4, points: [[35.72, 139.80], [35.721, 139.80]] })
const water = { id: 'water', report_type: 'information', category: 'water', difficulty: 0, start_lat: 35.689, start_lng: 139.76, road_geometry: null }

test('the line is checked against the reports already on the map', () => {
  const onRoute = reportsOnRoute(route, [blocked, caution, elsewhere, water])
  assert.deepEqual(onRoute.map((item) => item.report.id), ['blocked', 'caution'])
  const summary = routeReportSummary(route, [blocked, caution, elsewhere, water])
  assert.equal(summary.total, 2)
  assert.equal(summary.blocking, 1)
  assert.deepEqual(summary.levels.map((level) => [level.value, level.count]), [[4, 1], [1, 1]])
})

test('a route with nothing on it summarises as empty rather than unknown', () => {
  assert.deepEqual(routeReportSummary(route, [elsewhere]), { total: 0, blocking: 0, levels: [] })
  assert.deepEqual(routeReportSummary([], [blocked]), { total: 0, blocking: 0, levels: [] })
})

test('a 通れない report on the line produces a detour beside it', () => {
  const [suggestion] = detourSuggestions(route, [blocked])
  assert.ok(suggestion, 'a blocking report must produce a suggestion')
  assert.deepEqual(suggestion.reportIds, ['blocked'])
  // ~140m off the line, which is clear of the report's own ~330m stretch.
  const offset = distanceMeters([35.6895, 139.76], [suggestion.point.lat, suggestion.point.lng])
  assert.ok(offset > 100 && offset < 200, `offset ${offset}m is outside the intended band`)
  assert.equal(suggestion.level.value, 4)
})

test('注意 reports do not trigger a detour; 押し歩き does', () => {
  assert.equal(detourSuggestions(route, [caution]).length, 0)
  assert.equal(detourSuggestions(route, [walkOnly]).length, 1)
})

test('reports on one blocked stretch merge into a single detour', () => {
  const second = roadReport({ id: 'blocked-2', difficulty: 4, points: [[35.6905, 139.76], [35.692, 139.76]] })
  const suggestions = detourSuggestions(route, [blocked, second])
  assert.equal(suggestions.length, 1)
  assert.deepEqual(suggestions[0].reportIds.sort(), ['blocked', 'blocked-2'])
})

test('suggestions are capped so the sheet never becomes a wall of them', () => {
  const many = Array.from({ length: 6 }, (_, index) => roadReport({
    id: `r${index}`,
    difficulty: 4,
    points: [[35.682 + index * 0.003, 139.76], [35.6835 + index * 0.003, 139.76]],
  }))
  assert.equal(detourSuggestions(route, many, { maxSuggestions: 3 }).length, 3)
  assert.equal(detourSuggestions(route, many, { maxSuggestions: 2 }).length, 2)
})

test('no line and no reports yield no suggestion instead of a broken point', () => {
  assert.deepEqual(detourSuggestions([], [blocked]), [])
  assert.deepEqual(detourSuggestions([[35, 139]], [blocked]), [])
  assert.deepEqual(detourSuggestions(route, []), [])
  // A report with no usable geometry cannot be located, so it is skipped.
  const geometryless = { id: 'ghost', report_type: 'road', difficulty: 4, road_geometry: null }
  assert.deepEqual(detourSuggestions(route, [geometryless]), [])
})

test('points are accepted as objects as well as pairs', () => {
  const asObjects = route.map(([lat, lng]) => ({ lat, lng }))
  assert.equal(reportsOnRoute(asObjects, [blocked]).length, 1)
  assert.equal(detourSuggestions(asObjects, [blocked]).length, 1)
})

// The diagonal case that the cell-overlap test got wrong: an 8.3km straight line
// between two taps, and a report laid on the middle of it. Sampling both
// geometries at one cell per step made `roadsOverlap()` answer false for
// geometry that is, by construction, exactly on the line.
test('a report laid on a long diagonal line counts as on the line', () => {
  const A = { lat: 35.64120664262928, lng: 139.74650063476565 }
  const B = { lat: 35.696989591196065, lng: 139.80829873046878 }
  const line = []
  for (let index = 0; index <= 10; index += 1) {
    const ratio = index / 10
    line.push([A.lat + (B.lat - A.lat) * ratio, A.lng + (B.lng - A.lng) * ratio])
  }
  const at = (ratio: number): [number, number] => [A.lat + (B.lat - A.lat) * ratio, A.lng + (B.lng - A.lng) * ratio]
  const along = roadReport({ id: 'along', difficulty: 4, points: [at(0.38), at(0.46)] })
  // A 6m sidestep is still the same street — a tap is not that precise.
  const offset = roadReport({
    id: 'offset',
    difficulty: 4,
    points: [at(0.6), at(0.66)].map(([lat, lng]) => [lat + 0.00005, lng]),
  })
  // The parallel street ~100m east is not on it.
  const parallel = roadReport({ id: 'parallel', difficulty: 4, points: [at(0.5), at(0.55)].map(([lat, lng]) => [lat, lng + 0.001]) })

  assert.deepEqual(reportsOnRoute(line, [along]).map((item) => item.report.id), ['along'])
  assert.deepEqual(reportsOnRoute(line, [offset]).map((item) => item.report.id), ['offset'])
  assert.deepEqual(reportsOnRoute(line, [parallel]), [])
  assert.equal(linesWithin(line, [at(0.3), at(0.31)]), true)
})

test('a report crossing the line counts even when its own points are far apart', () => {
  // Two vertices ~900m apart, both outside the corridor, straddling the line.
  const crossing = roadReport({
    id: 'crossing',
    difficulty: 4,
    points: [[35.69, 139.754], [35.69, 139.766]],
  })
  assert.equal(linesWithin(route, crossing.road_geometry), true)
  assert.equal(reportsOnRoute(route, [crossing]).length, 1)
  // A report that stops 100m short of the line does not count.
  const short = roadReport({ id: 'short', difficulty: 4, points: [[35.69, 139.753], [35.69, 139.754]] })
  assert.deepEqual(reportsOnRoute(route, [short]), [])
})

test('a report with no stored geometry is judged by its start and end points', () => {
  const noGeometry = {
    id: 'ends',
    report_type: 'road',
    difficulty: 2,
    start_lat: 35.695,
    start_lng: 139.76,
    end_lat: 35.697,
    end_lng: 139.76,
    road_geometry: null,
  }
  assert.deepEqual(reportsOnRoute(route, [noGeometry]).map((item) => item.report.id), ['ends'])
  // A tap-report that carries only one coordinate is an obstacle where it sits,
  // so on the line it counts; 300m off it does not.
  const onLine = { id: 'dot', report_type: 'road', difficulty: 2, start_lat: 35.695, start_lng: 139.76, road_geometry: null }
  assert.deepEqual(reportsOnRoute(route, [onLine]).map((item) => item.report.id), ['dot'])
  const offLine = { id: 'beside', report_type: 'road', difficulty: 2, start_lat: 35.695, start_lng: 139.763, road_geometry: null }
  assert.deepEqual(reportsOnRoute(route, [offLine]), [])
})

// The finished panel's level breakdown. 快適 (0) is the case that shipped
// broken: the panel asks for every report on the line, so a level-0 report must
// count rather than be filtered away, and the levels come back in ramp order.
test('routeReportLevels counts a 快適 report and keeps ramp order', () => {
  const reports = [
    { id: 'comfortable', difficulty: 0 },
    { id: 'aggregated', average_difficulty: 4, difficulty: 1 },
    { id: 'note', difficulty: 1 },
  ]
  assert.deepEqual(
    // routeReportLevels' param is still untyped (its `reports = []` infers
    // never[]), so the fixture array is cast.
    routeReportLevels(reports as never[]).map(({ level, count }) => [level.value, count]),
    [[0, 1], [1, 1], [4, 1]],
  )
  assert.deepEqual(routeReportLevels([]), [])
  assert.deepEqual(routeReportLevels(undefined), [])
})
