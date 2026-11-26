package jp.cycload.navcore

import kotlin.math.abs

/**
 * Turns a shared waypoint list into the turn instructions NavCore understands.
 * The points are authoritative (§4.1), so this only measures the bearings
 * between them; it never invents a different line. Straight shaping points are
 * silent: a 1km-spaced web route would otherwise announce 直進 at every point.
 */
object WaypointGuidance {
    private const val STRAIGHT_DEGREES = 20.0

    fun instructions(points: List<GeoPoint>): List<NavInstruction> {
        if (points.size < 3) return emptyList()
        val cumulative = cumulativeDistances(points)
        val instructions = ArrayList<NavInstruction>()
        for (index in 1 until points.lastIndex) {
            val incoming = bearingDegrees(points[index - 1], points[index])
            val outgoing = bearingDegrees(points[index], points[index + 1])
            val delta = normalizedTurn(incoming, outgoing)
            if (abs(delta) < STRAIGHT_DEGREES) continue
            instructions.add(
                NavInstruction(
                    sign = signFor(delta),
                    streetName = null,
                    distanceMeters = 0.0,
                    startAlongMeters = cumulative[index],
                ),
            )
        }
        return instructions
    }

    /** Positive is a right-hand turn, matching GraphHopper's sign convention. */
    fun normalizedTurn(incomingDegrees: Double, outgoingDegrees: Double): Double {
        var delta = (outgoingDegrees - incomingDegrees) % 360.0
        if (delta <= -180.0) delta += 360.0
        if (delta > 180.0) delta -= 360.0
        return delta
    }

    fun signFor(deltaDegrees: Double): Int = when {
        deltaDegrees >= 135.0 -> 3
        deltaDegrees >= 45.0 -> 2
        deltaDegrees >= 0.0 -> 1
        deltaDegrees <= -135.0 -> -3
        deltaDegrees <= -45.0 -> -2
        else -> -1
    }
}
