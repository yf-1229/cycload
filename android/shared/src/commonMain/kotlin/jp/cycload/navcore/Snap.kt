package jp.cycload.navcore

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.PI
import kotlin.math.sqrt

data class Fix(
    val point: GeoPoint,
    // Vertical speed accuracy does not matter; 0.0 means "unknown", treated as
    // stationary, because announcing guidance ahead while standing still is
    // worse than suppressing it.
    val speedMetersPerSecond: Double = 0.0,
    val timestampMillis: Long,
)

data class SnapResult(
    val crossTrackMeters: Double,
    val alongMeters: Double,
    val segmentIndex: Int,
)

/**
 * Projects a location onto the stored route. Self-crossing and out-and-back
 * routes are the reason this is not a simple nearest-segment scan: the ±window
 * preference around the last along distance keeps the match on the leg the
 * rider is actually on (design spec §6.1).
 */
class RouteSnapper(private val points: List<GeoPoint>) {
    private val cumulative = cumulativeDistances(points)

    val totalMeters: Double
        get() = if (cumulative.isEmpty()) 0.0 else cumulative.last()

    /**
     * The window is a tie-breaker for self-crossing and out-and-back routes,
     * not an absolute preference: a fix that jumped far past the window must
     * still snap to its true position instead of being coerced back to the
     * window's edge (whose in-window candidates are segment-endpoint caps
     * with a huge cross-track). So the in-window match wins only when its
     * cross-track is competitive with the best anywhere-match (design §6.1).
     */
    fun windowedSnap(
        location: GeoPoint,
        nearAlong: Double?,
        windowMeters: Double = 200.0,
        crossTrackSlackMeters: Double = 10.0,
    ): SnapResult {
        if (points.size < 2) return SnapResult(0.0, 0.0, 0)
        var bestInWindow: SnapResult? = null
        var bestAnywhere: SnapResult? = null
        for (index in 0 until points.size - 1) {
            val candidate = projectOntoSegment(location, index)
            if (bestAnywhere == null || abs(candidate.crossTrackMeters) < abs(bestAnywhere.crossTrackMeters)) {
                bestAnywhere = candidate
            }
            if (nearAlong != null &&
                candidate.alongMeters >= nearAlong - windowMeters &&
                candidate.alongMeters <= nearAlong + windowMeters
            ) {
                if (bestInWindow == null || abs(candidate.crossTrackMeters) < abs(bestInWindow.crossTrackMeters)) {
                    bestInWindow = candidate
                }
            }
        }
        val inWindow = bestInWindow
        val anywhere = bestAnywhere
        if (inWindow != null && anywhere != null) {
            return if (inWindow.crossTrackMeters <= anywhere.crossTrackMeters + crossTrackSlackMeters) inWindow else anywhere
        }
        return inWindow ?: anywhere ?: SnapResult(0.0, 0.0, 0)
    }

    /** Returns the route point at a given along-path distance. */
    fun pointAt(alongMeters: Double): GeoPoint {
        if (points.isEmpty()) return GeoPoint(0.0, 0.0)
        val along = min(max(alongMeters, 0.0), totalMeters)
        for (index in 1 until points.size) {
            if (cumulative[index] >= along) {
                val length = cumulative[index] - cumulative[index - 1]
                val ratio = if (length <= 0.0) 0.0 else (along - cumulative[index - 1]) / length
                val from = points[index - 1]
                val to = points[index]
                return GeoPoint(
                    latitude = from.latitude + (to.latitude - from.latitude) * ratio,
                    longitude = from.longitude + (to.longitude - from.longitude) * ratio,
                )
            }
        }
        return points.last()
    }

    private fun projectOntoSegment(location: GeoPoint, index: Int): SnapResult {
        val start = points[index]
        val end = points[index + 1]
        val midLat = (start.latitude + end.latitude) / 2.0
        val metersPerLngDeg = METERS_PER_DEGREE_LAT * cos(midLat * PI / 180.0)
        val bx = (end.longitude - start.longitude) * metersPerLngDeg
        val by = (end.latitude - start.latitude) * METERS_PER_DEGREE_LAT
        val lx = (location.longitude - start.longitude) * metersPerLngDeg
        val ly = (location.latitude - start.latitude) * METERS_PER_DEGREE_LAT
        val lengthSquared = bx * bx + by * by
        val t = if (lengthSquared <= 0.0) 0.0 else min(1.0, max(0.0, (lx * bx + ly * by) / lengthSquared))
        val cross = hypot(lx - t * bx, ly - t * by)
        val alongSegment = sqrt((t * bx) * (t * bx) + (t * by) * (t * by))
        return SnapResult(crossTrackMeters = cross, alongMeters = cumulative[index] + alongSegment, segmentIndex = index)
    }
}
