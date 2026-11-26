package jp.cycload.navcore

enum class LocationMode { MOVING, STATIONARY, PAUSED }

enum class LocationPriority { HIGH_ACCURACY, BALANCED }

/** The request the service should have registered with FusedLocation. */
data class LocationPace(
    val mode: LocationMode,
    val intervalMillis: Long,
    val priority: LocationPriority,
)

/**
 * Design spec §7.2 and §6.4: 1 Hz high accuracy while moving, 5 s balanced
 * after 30 s stopped, 10 s while the rider has paused navigation. All timing
 * comes from the fix timestamps so the JVM tests reproduce the ride exactly.
 */
class LocationPacing(
    private val stationarySpeedThreshold: Double = 1.5,
    private val stationaryAfterSeconds: Double = 30.0,
    private val movingIntervalMillis: Long = 1_000,
    private val stationaryIntervalMillis: Long = 5_000,
    private val pausedIntervalMillis: Long = 10_000,
) {
    private var stationarySinceMillis: Long? = null
    private var paused = false

    var mode: LocationMode = LocationMode.MOVING
        private set

    fun current(): LocationPace = paceFor(mode)

    /** Returns a new pace only when the caller must restart location updates. */
    fun onFix(timestampMillis: Long, speedMetersPerSecond: Double): LocationPace? {
        if (paused) return null
        val moving = speedMetersPerSecond >= stationarySpeedThreshold
        if (moving) {
            stationarySinceMillis = null
        } else if (stationarySinceMillis == null) {
            stationarySinceMillis = timestampMillis
        }
        val since = stationarySinceMillis
        val next = if (since != null && timestampMillis - since >= stationaryAfterSeconds * 1000.0) {
            LocationMode.STATIONARY
        } else {
            LocationMode.MOVING
        }
        if (next == mode) return null
        mode = next
        return paceFor(next)
    }

    fun pause(): LocationPace {
        paused = true
        mode = LocationMode.PAUSED
        stationarySinceMillis = null
        return paceFor(LocationMode.PAUSED)
    }

    fun resume(): LocationPace {
        paused = false
        mode = LocationMode.MOVING
        stationarySinceMillis = null
        return paceFor(LocationMode.MOVING)
    }

    private fun paceFor(mode: LocationMode): LocationPace = when (mode) {
        LocationMode.MOVING -> LocationPace(mode, movingIntervalMillis, LocationPriority.HIGH_ACCURACY)
        LocationMode.STATIONARY -> LocationPace(mode, stationaryIntervalMillis, LocationPriority.BALANCED)
        LocationMode.PAUSED -> LocationPace(mode, pausedIntervalMillis, LocationPriority.BALANCED)
    }
}
