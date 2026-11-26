package jp.cycload.navcore

import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class NavCoreTest {
    // A straight 1km line going north (0.00089832° of latitude is 100.0006m,
    // so segment boundaries stay on round numbers) with one right turn at 800m.
    private val routePoints = (0..10).map { GeoPoint(35.0 + it * 0.00089832, 139.0) }
    private val cumulativePoints: DoubleArray = cumulativeDistances(routePoints)
    private val turnAt = cumulativePoints[8]

    private fun route(instructions: List<NavInstruction> = listOf(NavInstruction(2, "国道246号", 200.0, turnAt))) =
        NavRoute(
            points = routePoints,
            distanceMeters = cumulativePoints.last(),
            timeSeconds = 400.0,
            instructions = instructions,
            appliedReportIds = listOf("report-1"),
        )

    private fun fixAlong(along: Double, offsetMeters: Double = 0.0, speed: Double = 5.0, atMillis: Long): Fix {
        val clamped = along.coerceIn(0.0, cumulativePoints.last())
        val index = (1 until cumulativePoints.size).first { cumulativePoints[it] >= clamped }
        val segmentStart = routePoints[index - 1]
        val segment = routePoints[index]
        val ratio = if (clamped <= 0.0) 0.0 else (clamped - cumulativePoints[index - 1]) / (cumulativePoints[index] - cumulativePoints[index - 1])
        return Fix(
            // The route runs north–south, so a cross-track offset goes east
            // (longitude): ~91.2km per degree at lat 35.
            point = GeoPoint(
                latitude = segmentStart.latitude + (segment.latitude - segmentStart.latitude) * ratio,
                longitude = segmentStart.longitude + offsetMeters / 91_200.0,
            ),
            speedMetersPerSecond = speed,
            timestampMillis = atMillis,
        )
    }

    @Test
    fun announcesEachDistanceBandExactlyOnce() {
        val core = NavCore(route())
        val announcements = ArrayList<NavEvent.Announce>()
        var at = 0L
        for (along in listOf(0.0, 100.0, 200.0, 300.0, 400.0, 500.0, 610.0, 700.0, 745.0, 760.0, 786.0, 800.0, 850.0, 900.0, 940.0)) {
            at += 4000
            for (event in core.onFix(fixAlong(along, atMillis = at))) {
                if (event is NavEvent.Announce) announcements.add(event)
            }
        }
        val texts = announcements.map { it.text }
        assertTrue(announcements.size == 3, "expected exactly three announcements, got $texts")
        val turnPattern = Regex("\\d+m先、右折（国道246号） です")
        assertTrue(turnPattern.matches(texts[0]), texts[0])
        assertTrue(turnPattern.matches(texts[1]), texts[1])
        assertTrue(texts[2].startsWith("まもなく"), texts[2])
        // The bands fire in order and each within its own range.
        assertTrue(announcements[0].remainingToTurnMeters <= 200.0)
        assertTrue(announcements[1].remainingToTurnMeters <= 60.0)
        assertTrue(announcements[2].remainingToTurnMeters <= 15.0)
        assertTrue(announcements[0].remainingToTurnMeters > 60.0)
    }

    @Test
    fun enteringBelowTheLargeBandDoesNotReannounceItLater() {
        val core = NavCore(route())
        val announcements = ArrayList<NavEvent.Announce>()
        for ((index, along) in listOf(745.0, 760.0, 786.0).withIndex()) {
            announcements.addAll(
                core.onFix(fixAlong(along, atMillis = index * 4_000L))
                    .filterIsInstance<NavEvent.Announce>(),
            )
        }
        assertEquals(2, announcements.size, announcements.map { it.text }.toString())
        assertTrue(announcements[0].text.contains("右折"))
        assertTrue(announcements[1].text.startsWith("まもなく"))
    }

    @Test
    fun arrivingWithin25MetersEndsTheSession() {
        val core = NavCore(route())
        val before = (0 until 10).flatMap { index ->
            core.onFix(fixAlong(20.0 + index * 100.0, atMillis = index * 20_000L))
        }
        assertTrue(before.none { it is NavEvent.Arrived })
        val end = core.onFix(fixAlong(cumulativePoints.last() - 10.0, atMillis = 200_000L))
        assertTrue(end.filterIsInstance<NavEvent.Arrived>().isNotEmpty())
        assertEquals(NavPhase.ARRIVED, core.phase)
        // Once arrived, no further events come off.
        assertTrue(core.onFix(fixAlong(cumulativePoints.last(), atMillis = 220_000L)).isEmpty())
    }

    @Test
    fun offRouteTakesFiveSustainedSecondsThenReroutesEveryFifteen() {
        val core = NavCore(route())
        var at = 0L
        var along = 0.0
        while (along < 300.0) {
            along += 50.0
            at += 10_000
            core.onFix(fixAlong(along, atMillis = at))
        }
        assertEquals(NavPhase.NAVIGATING, core.phase)

        at += 2000
        assertTrue(core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at)).none { it is NavEvent.OffRoute })
        at += 5000
        val gone = core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at))
        assertTrue(gone.filterIsInstance<NavEvent.OffRoute>().isNotEmpty(), "expected OffRoute after 5s sustained")
        assertEquals(NavPhase.OFF_ROUTE, core.phase)
        // The first reroute is scheduled 15s after the notice, not fired with it.
        assertTrue(gone.none { it is NavEvent.RerouteRequested })

        at += 10_000
        assertTrue(core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at)).none { it is NavEvent.RerouteRequested })
        at += 6_000
        assertEquals(1, core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at)).filterIsInstance<NavEvent.RerouteRequested>().single().attempt)
        at += 5_000
        assertTrue(core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at)).none { it is NavEvent.RerouteRequested })
        at += 11_000
        assertEquals(2, core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at)).filterIsInstance<NavEvent.RerouteRequested>().single().attempt)

        // Back on the line clears off-route.
        at += 1_000
        val back = core.onFix(fixAlong(along, atMillis = at))
        assertTrue(back.filterIsInstance<NavEvent.BackOnRoute>().isNotEmpty())
        assertEquals(NavPhase.NAVIGATING, core.phase)
    }

    @Test
    fun gpsNoiseRetreatsAreIgnoredButRealBacktrackingIsAccepted() {
        val core = NavCore(route())
        core.onFix(fixAlong(400.0, atMillis = 0))
        // A 50m backwards jump is treated as noise: along does not move.
        core.onFix(fixAlong(350.0, atMillis = 1000))
        assertTrue(abs(core.alongMeters - 400.0) < 1.0, "along moved to ${core.alongMeters}")
        // A 10m retreat is a real backtrack and is accepted.
        core.onFix(fixAlong(390.0, atMillis = 2000))
        assertTrue(abs(core.alongMeters - 390.0) < 1.0, "along should track the retreat, got ${core.alongMeters}")
    }

    @Test
    fun standingStillFreezesTheAlongPosition() {
        val core = NavCore(route())
        core.onFix(fixAlong(300.0, atMillis = 0, speed = 0.0))
        // Five seconds stationary at a slightly advanced position: frozen.
        core.onFix(fixAlong(340.0, atMillis = 6000, speed = 0.0))
        assertTrue(abs(core.alongMeters - 300.0) < 1.0, "stationary drift should not advance along, got ${core.alongMeters}")
        // Moving again unfreezes on the next fix.
        core.onFix(fixAlong(340.0, atMillis = 7000, speed = 4.0))
        assertTrue(abs(core.alongMeters - 340.0) < 1.0)
    }

    @Test
    fun parsesTheWorkerRouteJson() {
        val json = """
        {
          "distance": 911.9, "time": 328000,
          "points": {
            "type": "LineString",
            "coordinates": [[139.0, 35.0], [139.005, 35.0], [139.01, 35.0]]
          },
          "instructions": [
            { "sign": 2, "street_name": "国道246号", "distance": 800.0, "interval": [1, 2] },
            { "sign": 4, "distance": 100.0, "interval": [0, 1] }
          ],
          "applied_report_ids": ["r1", "r2"]
        }
        """.trimIndent()
        val parsed = NavRoute.fromNavJson(json)
        assertEquals(
            listOf(GeoPoint(35.0, 139.0), GeoPoint(35.0, 139.005), GeoPoint(35.0, 139.01)),
            parsed.points,
        )
        assertEquals(2, parsed.instructions.size)
        assertEquals(328.0, parsed.timeSeconds, 0.001)
        assertEquals(2, parsed.instructions[0].sign)
        assertEquals("国道246号", parsed.instructions[0].streetName)
        // The first instruction's interval starts at point index 1, i.e. the
        // halfway point of this line: ~456m along.
        assertTrue(abs(parsed.instructions[0].startAlongMeters - 456.0) < 3.0, "instruction start along was ${parsed.instructions[0].startAlongMeters}")
        assertEquals(0.0, parsed.instructions[1].startAlongMeters)
        assertEquals(listOf("r1", "r2"), parsed.appliedReportIds)
    }

    @Test
    fun guidanceTextFormatsDistancesAndCutsStreetNames() {
        val longName = "とても長い道の名前が続いていて二十文字を超えています"
        assertEquals("200m先、右折（${longName.take(20)}） です", guidanceText(NavInstruction(2, longName, 0.0, 100.0), 200.0, 200.0))
        assertEquals("60m先、左折 です", guidanceText(NavInstruction(-2, null, 0.0, 100.0), 60.0, 60.0))
        assertEquals("まもなく、急右折 です", guidanceText(NavInstruction(3, "", 0.0, 100.0), 10.0, 15.0))
        assertEquals("1.2km先、環状交差点に入る です", guidanceText(NavInstruction(6, null, 0.0, 100.0), 1230.0, 200.0))
        assertEquals("目的地です", guidanceText(NavInstruction(4, null, 0.0, 100.0), 0.0, 15.0))
    }

    @Test
    fun theArrivalInstructionDoesNotRepeatAtEveryBand() {
        val arrival = NavRoute(
            points = routePoints,
            distanceMeters = cumulativePoints.last(),
            timeSeconds = 400.0,
            instructions = listOf(NavInstruction(4, null, 0.0, cumulativePoints.last())),
            appliedReportIds = emptyList(),
        )
        val core = NavCore(arrival)
        val announcements = ArrayList<NavEvent>()
        for ((index, along) in listOf(500.0, 700.0, 850.0, 900.0, 950.0, 995.0).withIndex()) {
            announcements.addAll(core.onFix(fixAlong(along, atMillis = index * 20_000L)))
        }
        assertTrue(announcements.none { it is NavEvent.Announce }, "arrival must be spoken once, by Arrived")
        assertTrue(announcements.any { it is NavEvent.Arrived })
    }

    @Test
    fun rerouteFailureWaitsForRetryAfterAndKeepsTheRoute() {
        val core = NavCore(route())
        var at = 0L
        var along = 0.0
        while (along < 300.0) {
            along += 50.0
            at += 10_000
            core.onFix(fixAlong(along, atMillis = at))
        }
        at += 2_000
        core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at))
        at += 5_000
        assertTrue(core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at)).any { it is NavEvent.OffRoute })
        assertEquals(NavPhase.OFF_ROUTE, core.phase)

        // 15s after the notice the first attempt fires.
        at += 15_000
        val attempt = core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at))
            .filterIsInstance<NavEvent.RerouteRequested>().single()
        assertEquals(1, attempt.attempt)
        // The server answers 429 Retry-After: 120: the banner counts that down,
        // and the route in use does not change.
        core.onRerouteFailed(at, retryAfterSeconds = 120)
        assertEquals(120, core.secondsUntilReroute(at))
        val oldRoute = core.route

        at += 100_000
        assertTrue(core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at)).none { it is NavEvent.RerouteRequested })
        assertEquals(20, core.secondsUntilReroute(at))
        at += 21_000
        assertEquals(
            2,
            core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at))
                .filterIsInstance<NavEvent.RerouteRequested>().single().attempt,
        )
        assertTrue(core.route === oldRoute)
        assertEquals(NavPhase.OFF_ROUTE, core.phase)
    }

    @Test
    fun theRerouteClockAdvancesWithoutNewFixes() {
        val core = NavCore(route())
        var at = 0L
        var along = 0.0
        while (along < 300.0) {
            along += 50.0
            at += 10_000
            core.onFix(fixAlong(along, atMillis = at))
        }
        at += 2_000
        core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at))
        at += 5_000
        assertTrue(core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at)).any { it is NavEvent.OffRoute })

        // No more fixes: the rider stopped. The scheduled attempt still fires.
        at += 14_000
        assertTrue(core.onTick(at).isEmpty())
        at += 1_000
        assertEquals(1, core.onTick(at).filterIsInstance<NavEvent.RerouteRequested>().single().attempt)
        assertEquals(15, core.secondsUntilReroute(at))
    }

    @Test
    fun theThreeAttemptCapReopensAfterItsWindow() {
        val core = NavCore(
            route(),
            NavConfig(rerouteIntervalSeconds = 1.0, rerouteWindowSeconds = 10.0),
        )
        var at = 0L
        var along = 0.0
        while (along < 300.0) {
            along += 50.0
            at += 10_000
            core.onFix(fixAlong(along, atMillis = at))
        }
        at += 2_000
        core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at))
        at += 5_000
        assertTrue(core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at)).any { it is NavEvent.OffRoute })

        at += 1_000
        val first = core.onTick(at).filterIsInstance<NavEvent.RerouteRequested>().single()
        assertEquals(1, first.attempt)
        val firstAttemptAt = at
        core.onRerouteFailed(at)
        at += 1_000
        assertEquals(2, core.onTick(at).filterIsInstance<NavEvent.RerouteRequested>().single().attempt)
        core.onRerouteFailed(at)
        at += 1_000
        assertEquals(3, core.onTick(at).filterIsInstance<NavEvent.RerouteRequested>().single().attempt)
        core.onRerouteFailed(at)

        // The fourth tick is inside the 10s window: no attempt, just a wait.
        at += 1_000
        assertTrue(core.onTick(at).isEmpty())
        assertTrue((core.secondsUntilReroute(at) ?: 0) > 0)

        // Once the oldest attempt leaves the window the schedule reopens.
        at = firstAttemptAt + 10_000 + 1
        assertTrue(core.onTick(at).any { it is NavEvent.RerouteRequested })
    }

    @Test
    fun fewerThanFifteenSecondsNeverShortensTheRetryAfterWait() {
        val core = NavCore(route())
        var at = 0L
        var along = 0.0
        while (along < 300.0) {
            along += 50.0
            at += 10_000
            core.onFix(fixAlong(along, atMillis = at))
        }
        at += 2_000
        core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at))
        at += 5_000
        core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at))
        at += 15_000
        core.onFix(fixAlong(along, offsetMeters = 40.0, atMillis = at))
        core.onRerouteFailed(at, retryAfterSeconds = 3)
        assertEquals(15, core.secondsUntilReroute(at))
    }

    @Test
    fun aSuccessfulRerouteResetsAlongAndReannouncesTheSameBands() {
        val core = NavCore(route())
        var at = 0L
        // Announce the 200m band on the original route.
        assertTrue(core.onFix(fixAlong(620.0, atMillis = at)).any { it is NavEvent.Announce })
        at += 10_000
        // Step off the line long enough to enter OFF_ROUTE.
        core.onFix(fixAlong(620.0, offsetMeters = 40.0, atMillis = at))
        at += 5_000
        assertTrue(core.onFix(fixAlong(620.0, offsetMeters = 40.0, atMillis = at)).any { it is NavEvent.OffRoute })

        core.onRerouteSucceeded(route())
        assertEquals(NavPhase.NAVIGATING, core.phase)
        assertTrue(abs(core.alongMeters) < 1.0, "along should restart at the new route's origin")

        // Same route, same instruction: the band must fire again because the
        // announcements belong to the replaced route.
        val events = core.onFix(fixAlong(620.0, atMillis = at + 1_000))
        assertTrue(events.any { it is NavEvent.Announce }, "expected a fresh announcement after reroute")
    }

    @Test
    fun previewEstimatesAndSpeechChunksStayBounded() {
        assertEquals(240.0, estimatedBikeSeconds(1000.0), 0.01)
        assertEquals("1分未満", formatEstimate(20.0))
        assertEquals("1時間20分", formatEstimate(4_800.0))
        val long = "あ".repeat(150)
        val chunks = speechChunks(long)
        assertTrue(chunks.all { it.length <= 64 })
        assertTrue(chunks.joinToString("") == long)
        assertTrue(speechChunks("短い案内") == listOf("短い案内"))
    }
}
