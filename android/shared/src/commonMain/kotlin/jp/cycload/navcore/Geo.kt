package jp.cycload.navcore

import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot

data class GeoPoint(val latitude: Double, val longitude: Double)

const val METERS_PER_DEGREE_LAT = 111_320.0

// Local flat approximation. The routing distances involved (a turn announced at
// 200m, a 30m off-route threshold) are far below the curvature error at these
// scales, and this is what the design spec mandates (§6.1).
fun distanceMeters(a: GeoPoint, b: GeoPoint): Double {
    val midLat = (a.latitude + b.latitude) / 2.0
    val metersPerLngDeg = METERS_PER_DEGREE_LAT * cos(midLat * PI / 180.0)
    return hypot((b.longitude - a.longitude) * metersPerLngDeg, (b.latitude - a.latitude) * METERS_PER_DEGREE_LAT)
}

fun pathDistanceMeters(points: List<GeoPoint>): Double {
    var total = 0.0
    for (index in 1 until points.size) total += distanceMeters(points[index - 1], points[index])
    return total
}

fun cumulativeDistances(points: List<GeoPoint>): DoubleArray {
    val cumulative = DoubleArray(points.size)
    for (index in 1 until points.size) {
        cumulative[index] = cumulative[index - 1] + distanceMeters(points[index - 1], points[index])
    }
    return cumulative
}

// Bearing clockwise from true north, i.e. atan2's east axis needs the sign
// flipped: north = 0, east = 90.
fun bearingDegrees(from: GeoPoint, to: GeoPoint): Double {
    val midLat = (from.latitude + to.latitude) / 2.0
    val metersPerLngDeg = METERS_PER_DEGREE_LAT * cos(midLat * PI / 180.0)
    val dx = (to.longitude - from.longitude) * metersPerLngDeg
    val dy = (to.latitude - from.latitude) * METERS_PER_DEGREE_LAT
    val bearing = atan2(dx, dy) * 180.0 / PI
    return if (bearing < 0) bearing + 360.0 else bearing
}
