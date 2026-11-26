package jp.cycload.navcore

enum class NavPhase { NAVIGATING, OFF_ROUTE, ARRIVED }

data class NavConfig(
    // Guidance bands: one announcement per band per instruction (§6.2).
    val guidanceBandsMeters: List<Double> = listOf(200.0, 60.0, 15.0),
    val offRouteCrossTrackMeters: Double = 30.0,
    val offRouteSeconds: Double = 5.0,
    val rerouteIntervalSeconds: Double = 15.0,
    val maxReroutesInWindow: Int = 3,
    val rerouteWindowSeconds: Double = 300.0,
    // A retreat larger than this is GPS noise and is ignored (§6.1). Smaller
    // retreats are accepted: riding back along the route is a real thing
    // (the wrong turn that got you off route in the first place).
    val alongRetreatToleranceMeters: Double = 30.0,
    val snapWindowMeters: Double = 200.0,
    val stationarySpeedThreshold: Double = 1.5,
    val stationarySeconds: Double = 5.0,
    val arrivalMeters: Double = 25.0,
)

sealed class NavEvent {
    data class Announce(val text: String, val remainingToTurnMeters: Double) : NavEvent()

    data object BackOnRoute : NavEvent()
    data object OffRoute : NavEvent()
    data class RerouteRequested(val attempt: Int) : NavEvent()
    data object Arrived : NavEvent()
}

/**
 * Pure navigation control (design spec §6): the service owns no routing
 * decisions, it only feeds fixes in and plays what comes out. All timing is
 * driven by the fix timestamps the caller passes, never by wall-clock reads,
 * so synthetic traces in the JVM tests reproduce production behaviour exactly.
 *
 * The single owner of along/remaining state prevents the classic split-brain
 * where the foreground service and the UI disagree about where the rider is
 * (§6.5).
 */
class NavCore(route: NavRoute, val config: NavConfig = NavConfig()) {
    var route: NavRoute = route
        private set
    var snapper: RouteSnapper = RouteSnapper(route.points)
        private set

    private val announced = HashSet<String>()
    private var lastAlong = 0.0
    private var stationarySinceMillis: Long? = null
    private var offRouteSinceMillis: Long? = null
    private var nextRerouteAtMillis: Long? = null
    private val rerouteTimesMillis = ArrayList<Long>()

    var phase = NavPhase.NAVIGATING
        private set
    val alongMeters: Double get() = lastAlong
    val remainingMeters: Double get() = (snapper.totalMeters - lastAlong).coerceAtLeast(0.0)

    fun onFix(fix: Fix): List<NavEvent> {
        val events = ArrayList<NavEvent>()
        if (phase == NavPhase.ARRIVED) return events

        val snap = snapper.windowedSnap(fix.point, lastAlong, config.snapWindowMeters)

        // While standing still the along position freezes so handlebar wobble
        // cannot advance guidance (§6.1).
        if (fix.speedMetersPerSecond < config.stationarySpeedThreshold) {
            if (stationarySinceMillis == null) stationarySinceMillis = fix.timestampMillis
        } else {
            stationarySinceMillis = null
        }
        val frozen = stationarySinceMillis != null &&
            fix.timestampMillis - stationarySinceMillis!! >= config.stationarySeconds * 1000.0

        if (!frozen) {
            val delta = snap.alongMeters - lastAlong
            if (delta >= 0 || -delta <= config.alongRetreatToleranceMeters) {
                lastAlong = snap.alongMeters
            }
        }

        if (snapper.totalMeters - lastAlong <= config.arrivalMeters) {
            phase = NavPhase.ARRIVED
            events.add(NavEvent.Arrived)
            return events
        }

        updateOffRoute(snap.crossTrackMeters, fix.timestampMillis, events)
        announce(events)
        return events
    }

    private fun updateOffRoute(crossTrackMeters: Double, nowMillis: Long, events: MutableList<NavEvent>) {
        if (crossTrackMeters > config.offRouteCrossTrackMeters) {
            if (offRouteSinceMillis == null) offRouteSinceMillis = nowMillis
            if (nowMillis - offRouteSinceMillis!! >= config.offRouteSeconds * 1000.0) {
                if (phase == NavPhase.NAVIGATING) {
                    phase = NavPhase.OFF_ROUTE
                    events.add(NavEvent.OffRoute)
                    // The first reroute comes 15s after the off-route notice,
                    // not immediately — the rider heading back on their own is
                    // the common case (§6.3).
                    nextRerouteAtMillis = nowMillis + config.rerouteIntervalSeconds.toLong() * 1000
                }
                maybeReroute(nowMillis, events)
            }
        } else {
            offRouteSinceMillis = null
            nextRerouteAtMillis = null
            if (phase == NavPhase.OFF_ROUTE) {
                phase = NavPhase.NAVIGATING
                events.add(NavEvent.BackOnRoute)
            }
        }
    }

    /**
     * Reroute request failed. The route is kept and guidance continues; only
     * the next attempt moves. `Retry-After` is honoured when it is longer than
     * the normal 15s interval, per design spec §6.3.
     */
    fun onRerouteFailed(nowMillis: Long, retryAfterSeconds: Int? = null) {
        if (phase != NavPhase.OFF_ROUTE) return
        val waitSeconds = maxOf(
            config.rerouteIntervalSeconds,
            retryAfterSeconds?.coerceAtLeast(0)?.toDouble() ?: 0.0,
        )
        nextRerouteAtMillis = nowMillis + (waitSeconds * 1000.0).toLong()
    }

    /** A fresh route from the current position replaced the old one (§6.3). */
    fun onRerouteSucceeded(route: NavRoute) {
        this.route = route
        snapper = RouteSnapper(route.points)
        announced.clear()
        lastAlong = 0.0
        stationarySinceMillis = null
        offRouteSinceMillis = null
        nextRerouteAtMillis = null
        phase = NavPhase.NAVIGATING
        // rerouteTimesMillis deliberately survives: the 3-per-5-minutes cap is
        // about how often the shared router is asked, not about success rate.
    }

    /** Seconds until the next automatic retry, for the off-route banner. */
    fun secondsUntilReroute(nowMillis: Long): Int? {
        if (phase != NavPhase.OFF_ROUTE) return null
        val next = nextRerouteAtMillis ?: return null
        return (((next - nowMillis) + 999) / 1000).toInt().coerceAtLeast(0)
    }

    /**
     * The retry clock is not a fix clock: a rider who stopped while off route
     * still gets the scheduled attempt, and the banner countdown is driven by
     * this same timer (§6.3). Announcements still require a fix.
     */
    fun onTick(nowMillis: Long): List<NavEvent> {
        val events = ArrayList<NavEvent>()
        if (phase == NavPhase.OFF_ROUTE) maybeReroute(nowMillis, events)
        return events
    }

    private fun maybeReroute(nowMillis: Long, events: MutableList<NavEvent>) {
        val next = nextRerouteAtMillis ?: return
        if (nowMillis < next) return
        rerouteTimesMillis.removeAll { nowMillis - it > config.rerouteWindowSeconds * 1000.0 }
        if (rerouteTimesMillis.size < config.maxReroutesInWindow) {
            rerouteTimesMillis.add(nowMillis)
            nextRerouteAtMillis = nowMillis + config.rerouteIntervalSeconds.toLong() * 1000
            events.add(NavEvent.RerouteRequested(rerouteTimesMillis.size))
        } else {
            // Three attempts inside the window: keep the route and the banner,
            // and wait until the oldest attempt leaves the window instead of
            // going silent forever.
            nextRerouteAtMillis = rerouteTimesMillis.minOrNull()?.let {
                it + (config.rerouteWindowSeconds * 1000.0).toLong() + 1L
            }
        }
    }

    private fun announce(events: MutableList<NavEvent>) {
        if (phase != NavPhase.NAVIGATING) return
        // The instruction still ahead; instructions are sorted by startAlong by
        // construction (the route JSON gives them in order).
        // The arrival instruction is not a turn: announce() would repeat
        // 「目的地です」 at 200m/60m/15m. Arrival has its own event and voice
        // at 25m (§6.4).
        val instruction = route.instructions.firstOrNull {
            it.sign != 4 && it.startAlongMeters > lastAlong + 0.5
        } ?: return
        val toTurn = instruction.startAlongMeters - lastAlong
        for (band in config.guidanceBandsMeters.sorted()) {
            // Smallest fitting band first: a fix that first appears 50m before
            // the turn belongs to the 60m band, not to the 200m one.
            if (toTurn > band) continue
            if (toTurn < 0.5) return
            val key = "${instruction.sign}:${instruction.startAlongMeters}:${band.toInt()}"
            // The smallest fitting band is the one this fix belongs to. If it
            // already fired, a larger band must not announce again just
            // because the rider is now inside it too.
            if (announced.contains(key)) return
            announced.add(key)
            events.add(NavEvent.Announce(guidanceText(instruction, toTurn, band), toTurn))
            return
        }
    }
}
