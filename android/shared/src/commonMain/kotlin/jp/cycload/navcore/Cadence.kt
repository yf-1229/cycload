package jp.cycload.navcore

/**
 * What the foreground service should ask the location engine for next
 * (design spec §7.2). These are battery decisions, not guidance decisions:
 * guidance only cares that fixes keep arriving, while the cadence decides how
 * often the GPS radio wakes up. Moving is 1Hz at HIGH_ACCURACY; after 30s
 * stationary it drops to one fix every 5s at BALANCED, which is also what makes
 * a paused ride cost about 1%/h instead of 5%/h.
 */
data class LocationPolicy(val intervalMillis: Long, val highAccuracy: Boolean)

const val MOVING_FIX_INTERVAL_MILLIS = 1_000L
const val STATIONARY_FIX_INTERVAL_MILLIS = 5_000L
const val STATIONARY_CADENCE_MILLIS = 30_000L

/**
 * Remembers how long the rider has been stationary so the service can re-issue
 * `requestLocationUpdates` only when the answer actually changes. It reads fix
 * timestamps only, exactly like NavCore, so the JVM tests drive it with a
 * synthetic trace rather than a clock.
 *
 * The 30s is deliberately longer than NavCore's 5s freeze threshold: freezing
 * guidance is about jitter, relaxing the radio is about battery, and dropping
 * to 5s while a rider waits at a red light costs accuracy for nothing.
 */
class CadenceTracker(private val config: NavConfig = NavConfig()) {
    private var stationarySinceMillis: Long? = null

    /** The policy currently in force, e.g. to re-apply it after a restart. */
    var policy: LocationPolicy = LocationPolicy(MOVING_FIX_INTERVAL_MILLIS, highAccuracy = true)
        private set

    fun onFix(fix: Fix): LocationPolicy {
        if (fix.speedMetersPerSecond < config.stationarySpeedThreshold) {
            if (stationarySinceMillis == null) stationarySinceMillis = fix.timestampMillis
        } else {
            stationarySinceMillis = null
        }
        val since = stationarySinceMillis
        val relaxed = since != null && fix.timestampMillis - since >= STATIONARY_CADENCE_MILLIS
        policy = if (relaxed) {
            LocationPolicy(STATIONARY_FIX_INTERVAL_MILLIS, highAccuracy = false)
        } else {
            LocationPolicy(MOVING_FIX_INTERVAL_MILLIS, highAccuracy = true)
        }
        return policy
    }

    fun reset() {
        stationarySinceMillis = null
        policy = LocationPolicy(MOVING_FIX_INTERVAL_MILLIS, highAccuracy = true)
    }
}

/** §6.4 pause: one fix every 10s, and the map stops following. */
const val PAUSED_FIX_INTERVAL_MILLIS = 10_000L

fun pausedLocationPolicy(): LocationPolicy =
    LocationPolicy(PAUSED_FIX_INTERVAL_MILLIS, highAccuracy = false)

/**
 * §7.3: an OEM's background killer stops the foreground service, and guidance
 * dies silently — the notification freezes and nothing is said. This is how the
 * app notices: no fix for 30s while a ride is supposedly running.
 *
 * 30s is the pause cadence's own period times three, so a paused ride (one fix
 * every 10s) never trips it, while a killed service trips it on the second tick.
 */
const val GUIDANCE_STALE_MILLIS = 30_000L

fun isGuidanceStale(
    nowMillis: Long,
    lastFixMillis: Long?,
    staleMillis: Long = GUIDANCE_STALE_MILLIS,
): Boolean = lastFixMillis != null && nowMillis - lastFixMillis >= staleMillis

const val NOTICE_THROTTLE_MILLIS = 60_000L

/**
 * Whether the ongoing notification may be rewritten now (§7.2: once a minute
 * while the screen is off). A visible screen gets every update — the rider is
 * looking at it — and `lastNoticeMillis = 0` means nothing has been posted yet,
 * so the first update always goes out.
 *
 * Throttling matters because each `notify` wakes the system UI process; a 1Hz
 * feed of "残り1.2km" once a second is exactly the kind of cost that turns a 5%
 * per hour ride into a 9% one.
 */
fun shouldRefreshNotice(
    nowMillis: Long,
    lastNoticeMillis: Long,
    screenOn: Boolean,
    minIntervalMillis: Long = NOTICE_THROTTLE_MILLIS,
): Boolean {
    if (screenOn) return true
    if (lastNoticeMillis <= 0L) return true
    return nowMillis - lastNoticeMillis >= minIntervalMillis
}
