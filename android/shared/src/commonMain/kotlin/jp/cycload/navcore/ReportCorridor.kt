package jp.cycload.navcore

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Which loaded reports actually sit on the drawn line (design spec §5.5).
 *
 * This is a **corridor** test, not `roadsOverlap()`: aggregation asks "is this
 * the same road object", where a shared cell is enough, while this asks "will I
 * ride through it". A cell-sampling test on an 8.3km diagonal route measured
 * false against a report laid exactly on it (`src/lib/routeSuggest.js` records
 * that), which in the app would read as 「経路上に残った報告 0件」 on top of a
 * 通れない report.
 *
 * The only request a suggestion costs is the re-route the rider explicitly asks
 * for, so everything here works on reports the map already loaded.
 */
const val ROUTE_CORRIDOR_METERS = 30.0

/** 押し歩き(3) and 通れない(4) are levels a rider should be routed around. */
const val BLOCKING_DIFFICULTY = 3

/** A route can carry a thousand vertices; 240 keeps the test linear (see `thin`). */
private const val MAX_LINE_POINTS = 240
private const val MAX_REPORT_POINTS = 120

data class ReportOnRoute(val report: RoadReport, val difficulty: Int) {
    val level: DifficultyLevel get() = difficultyInfo(difficulty)
}

data class RouteReportSummary(
    val total: Int,
    val blocking: Int,
    val counts: List<Pair<DifficultyLevel, Int>>,
)

/**
 * Reports that sit on `route`, most severe first, information reports excluded:
 * a water tap on the line is not a reason to change the route.
 */
fun reportsOnRoute(
    route: List<GeoPoint>,
    reports: List<RoadReport>,
    minDifficulty: Int = 1,
): List<ReportOnRoute> {
    val line = thin(route, MAX_LINE_POINTS)
    if (line.size < 2 || reports.isEmpty()) return emptyList()
    val found = ArrayList<ReportOnRoute>()
    for (report in reports) {
        if (!report.isRoad) continue
        val difficulty = report.difficulty.coerceIn(0, 4)
        if (difficulty < minDifficulty) continue
        // A one-point legacy report still counts when it sits on the line: it is
        // an obstacle exactly where it was tapped.
        val geometry = when (report.points.size) {
            0 -> continue
            1 -> listOf(report.points[0], report.points[0])
            else -> thin(report.points, MAX_REPORT_POINTS)
        }
        if (!linesWithinLine(line, geometry)) continue
        found.add(ReportOnRoute(report, difficulty))
    }
    return found.sortedByDescending { it.difficulty }
}

fun routeReportSummary(route: List<GeoPoint>, reports: List<RoadReport>): RouteReportSummary {
    val onRoute = reportsOnRoute(route, reports)
    val counts = onRoute.groupingBy { it.difficulty }.eachCount()
    return RouteReportSummary(
        total = onRoute.size,
        blocking = onRoute.count { it.difficulty >= BLOCKING_DIFFICULTY },
        counts = counts.entries
            .sortedByDescending { it.key }
            .map { difficultyInfo(it.key) to it.value },
    )
}

/** Does this report's geometry come within [thresholdMeters] of the line, or cross it? */
fun linesWithin(
    route: List<GeoPoint>,
    report: List<GeoPoint>,
    thresholdMeters: Double = ROUTE_CORRIDOR_METERS,
): Boolean = linesWithinLine(thin(route, MAX_LINE_POINTS), thin(report, MAX_REPORT_POINTS), thresholdMeters)

private fun linesWithinLine(
    line: List<GeoPoint>,
    other: List<GeoPoint>,
    thresholdMeters: Double = ROUTE_CORRIDOR_METERS,
): Boolean {
    if (line.size < 2 || other.size < 2) return false
    if (!boundsIntersect(growBounds(boundsOf(line), thresholdMeters), boundsOf(other))) return false
    // A vertex of either polyline beside the other covers the usual case: two
    // traces of the same street.
    for (point in other) if (nearestOnLine(line, point) <= thresholdMeters) return true
    for (point in line) if (nearestOnLine(other, point) <= thresholdMeters) return true
    // Coarse reports (points up to 1km apart) can straddle the line with every
    // vertex further than the corridor; a crossing is on the line by definition.
    for (index in 1 until line.size) {
        for (otherIndex in 1 until other.size) {
            if (segmentsCross(line[index - 1], line[index], other[otherIndex - 1], other[otherIndex])) return true
        }
    }
    return false
}

/**
 * Sampling keeps the corridor test linear on a snapped route: the chord error
 * over 240 points on a 50km line is far below the 30m threshold.
 */
private fun thin(points: List<GeoPoint>, maxPoints: Int): List<GeoPoint> {
    if (points.size <= maxPoints) return points
    val step = (points.size - 1).toDouble() / (maxPoints - 1)
    val thinned = ArrayList<GeoPoint>(maxPoints)
    for (index in 0 until maxPoints - 1) thinned.add(points[(index * step).roundToInt()])
    thinned.add(points.last())
    return thinned
}

private data class Bounds(val south: Double, val west: Double, val north: Double, val east: Double)

private fun boundsOf(points: List<GeoPoint>): Bounds {
    var south = Double.MAX_VALUE
    var west = Double.MAX_VALUE
    var north = -Double.MAX_VALUE
    var east = -Double.MAX_VALUE
    for (point in points) {
        if (point.latitude < south) south = point.latitude
        if (point.latitude > north) north = point.latitude
        if (point.longitude < west) west = point.longitude
        if (point.longitude > east) east = point.longitude
    }
    return Bounds(south, west, north, east)
}

private fun growBounds(bounds: Bounds, meters: Double): Bounds {
    val lat = max(abs(bounds.north), abs(bounds.south))
    val deltaLat = meters / METERS_PER_DEGREE_LAT
    val metersPerDegreeLng = max(1.0, METERS_PER_DEGREE_LAT * cos(min(lat, 89.0) * kotlin.math.PI / 180.0))
    val deltaLng = meters / metersPerDegreeLng
    return Bounds(bounds.south - deltaLat, bounds.west - deltaLng, bounds.north + deltaLat, bounds.east + deltaLng)
}

private fun boundsIntersect(a: Bounds, b: Bounds): Boolean =
    !(a.north < b.south || b.north < a.south || a.east < b.west || b.east < a.west)

/** Distance in metres from `target` to the nearest point of the polyline. */
private fun nearestOnLine(line: List<GeoPoint>, target: GeoPoint): Double {
    var best = Double.MAX_VALUE
    for (index in 1 until line.size) {
        val a = line[index - 1]
        val b = line[index]
        val midLat = (a.latitude + b.latitude) / 2.0
        val metersPerDegreeLng = METERS_PER_DEGREE_LAT * cos(midLat * kotlin.math.PI / 180.0)
        val bx = (b.longitude - a.longitude) * metersPerDegreeLng
        val by = (b.latitude - a.latitude) * METERS_PER_DEGREE_LAT
        val px = (target.longitude - a.longitude) * metersPerDegreeLng
        val py = (target.latitude - a.latitude) * METERS_PER_DEGREE_LAT
        val lengthSquared = bx * bx + by * by
        val ratio = if (lengthSquared == 0.0) 0.0 else min(1.0, max(0.0, (px * bx + py * by) / lengthSquared))
        val distance = hypot(px - ratio * bx, py - ratio * by)
        if (distance < best) best = distance
    }
    return if (line.isEmpty()) Double.MAX_VALUE else best
}

private fun orientation(p: GeoPoint, q: GeoPoint, r: GeoPoint): Int {
    val value = (q.longitude - p.longitude) * (r.latitude - p.latitude) - (q.latitude - p.latitude) * (r.longitude - p.longitude)
    if (abs(value) < 1e-18) return 0
    return if (value > 0) 1 else -1
}

private fun onSegment(p: GeoPoint, q: GeoPoint, r: GeoPoint): Boolean =
    min(p.latitude, r.latitude) - 1e-12 <= q.latitude && q.latitude <= max(p.latitude, r.latitude) + 1e-12 &&
        min(p.longitude, r.longitude) - 1e-12 <= q.longitude && q.longitude <= max(p.longitude, r.longitude) + 1e-12

private fun segmentsCross(p1: GeoPoint, p2: GeoPoint, p3: GeoPoint, p4: GeoPoint): Boolean {
    val d1 = orientation(p3, p4, p1)
    val d2 = orientation(p3, p4, p2)
    val d3 = orientation(p1, p2, p3)
    val d4 = orientation(p1, p2, p4)
    if (d1 != d2 && d3 != d4) return true
    if (d1 == 0 && onSegment(p3, p1, p4)) return true
    if (d2 == 0 && onSegment(p3, p2, p4)) return true
    if (d3 == 0 && onSegment(p1, p3, p2)) return true
    if (d4 == 0 && onSegment(p1, p4, p2)) return true
    return false
}
