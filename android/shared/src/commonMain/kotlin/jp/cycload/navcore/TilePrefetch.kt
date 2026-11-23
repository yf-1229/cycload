package jp.cycload.navcore

import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.tan

/**
 * OpenFreeMap's published limits for offline prefetch: one download may be at
 * most 3,000 tiles OR 50 MB, with at most 4 parallel requests. Keep all three
 * in one place so the planner and the fetcher cannot drift apart.
 */
object TilePrefetch {
    const val MAX_BYTES = 50_000_000L
    const val MAX_TILES = 3_000
    const val MAX_CONCURRENCY = 4

    /** Zoom band worth carrying on a ride: neighbourhood through town scale. */
    val ZOOMS = 10..13

    /**
     * Sampling distance while walking the polyline. At 250m the same tile is
     * hit many times at urban zooms, but de-duplication means the request list
     * is bounded by the route length rather than by tile density.
     */
    const val SAMPLE_METERS = 250.0

    data class TileKey(val zoom: Int, val x: Int, val y: Int)

    data class TileSelection(val tiles: List<TileKey>, val dropped: Int)

    fun tileFor(point: GeoPoint, zoom: Int): TileKey {
        val side = 1 shl zoom
        val x = (((point.longitude + 180.0) / 360.0 * side).toInt()).coerceIn(0, side - 1)
        val latitude = point.latitude.coerceIn(-85.05112878, 85.05112878) * PI / 180.0
        val y = (((1.0 - ln(tan(latitude) + 1.0 / cos(latitude)) / PI) / 2.0) * side)
            .toInt().coerceIn(0, side - 1)
        return TileKey(zoom, x, y)
    }

    /** Tiles covering a route, de-duplicated and in deterministic fetch order. */
    fun routeTiles(
        points: List<GeoPoint>,
        zooms: IntRange = ZOOMS,
        sampleMeters: Double = SAMPLE_METERS,
    ): List<TileKey> {
        if (points.isEmpty()) return emptyList()
        val seen = LinkedHashSet<TileKey>()
        for (zoom in zooms) {
            seen.add(tileFor(points.first(), zoom))
            for (index in 1 until points.size) {
                val from = points[index - 1]
                val to = points[index]
                val steps = max(1, ceil(distanceMeters(from, to) / sampleMeters).toInt())
                for (step in 1..steps) {
                    val fraction = step.toDouble() / steps
                    seen.add(tileFor(GeoPoint(
                        from.latitude + (to.latitude - from.latitude) * fraction,
                        from.longitude + (to.longitude - from.longitude) * fraction,
                    ), zoom))
                }
            }
        }
        return seen.toList()
    }

    /** The 3,001st tile is never requested; report how many were cut. */
    fun select(planned: List<TileKey>, maxTiles: Int = MAX_TILES): TileSelection {
        if (planned.size <= maxTiles) return TileSelection(planned, 0)
        return TileSelection(planned.take(maxTiles), planned.size - maxTiles)
    }

    /** Fetch groups; every group is dispatched in parallel and awaits completion. */
    fun batches(tiles: List<TileKey>, maxConcurrency: Int = MAX_CONCURRENCY): List<List<TileKey>> {
        require(maxConcurrency >= 1) { "maxConcurrency must be positive" }
        return tiles.chunked(maxConcurrency)
    }
}

/**
 * Strict byte budget: callers ask before reading each chunk, so the total
 * downloaded never exceeds [maxBytes] even with four responses in flight.
 * A request that cannot be granted in full is truncated and not cached.
 */
class ByteBudget(private val maxBytes: Long = TilePrefetch.MAX_BYTES) {
    var used: Long = 0L
        private set

    var exhausted: Boolean = false
        private set

    fun reserve(requested: Long): Long {
        if (requested <= 0) return 0
        val grant = min(requested, maxBytes - used)
        if (grant <= 0) {
            exhausted = true
            return 0
        }
        used += grant
        if (grant < requested) exhausted = true
        return grant
    }

    /** A read can return fewer bytes than granted; that is not downloaded data. */
    fun refund(bytes: Long) {
        if (bytes > 0) used = (used - bytes).coerceAtLeast(0)
    }
}
