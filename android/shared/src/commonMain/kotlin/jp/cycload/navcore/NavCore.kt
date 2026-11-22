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
    private var lastRerouteAtMillis: Long? = null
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

    /**
     * Swaps in a rerouted line (§6.3): the new geometry starts where the rider
     * is, so `along` restarts at zero and every band is due again — otherwise
     * the 200m announcement for a turn on the new route would be suppressed by
     * the same band key from the old one. Off-route bookkeeping is cleared
     * because the reason for it was just removed, and the 3-per-5-minutes budget
     * is deliberately **not** cleared: it exists to stop a network failure loop
     * from hammering the Worker, and a successful reroute is no reason to grant
     * three more requests.
     */
    fun replaceRoute(newRoute: NavRoute) {
        route = newRoute
        snapper = RouteSnapper(newRoute.points)
        announced.clear()
        lastAlong = 0.0
        stationarySinceMillis = null
        offRouteSinceMillis = null
        lastRerouteAtMillis = null
        phase = NavPhase.NAVIGATING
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
                    lastRerouteAtMillis = nowMillis
                }
                val lastReroute = lastRerouteAtMillis
                if (lastReroute != null && nowMillis - lastReroute >= config.rerouteIntervalSeconds * 1000.0) {
                    rerouteTimesMillis.removeAll { nowMillis - it > config.rerouteWindowSeconds * 1000.0 }
                    if (rerouteTimesMillis.size < config.maxReroutesInWindow) {
                        rerouteTimesMillis.add(nowMillis)
                        lastRerouteAtMillis = nowMillis
                        events.add(NavEvent.RerouteRequested(rerouteTimesMillis.size))
                    }
                }
            }
        } else {
            offRouteSinceMillis = null
            if (phase == NavPhase.OFF_ROUTE) {
                phase = NavPhase.NAVIGATING
                events.add(NavEvent.BackOnRoute)
            }
        }
    }

    private fun announce(events: MutableList<NavEvent>) {
        if (phase != NavPhase.NAVIGATING) return
        // The instruction still ahead; instructions are sorted by startAlong by
        // construction (the route JSON gives them in order).
        val instruction = route.instructions.firstOrNull { it.startAlongMeters > lastAlong + 0.5 } ?: return
        val toTurn = instruction.startAlongMeters - lastAlong
        for (band in config.guidanceBandsMeters.sortedDescending()) {
            // Bands are descending: once a band no longer fits, none of the
            // smaller ones do either.
            if (toTurn !in 0.5..band) return
            val key = "${instruction.sign}:${instruction.startAlongMeters}:${band.toInt()}"
            if (announced.contains(key)) continue
            announced.add(key)
            events.add(NavEvent.Announce(guidanceText(instruction, toTurn, band), toTurn))
            return
        }
    }
}
