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
    fun aReroutedLineAnnouncesItsOwnTurnAgain() {
        val core = NavCore(route())
        var at = 0L
        // Ride up to 620m along the original line: 180m before the turn, so the
        // 200m band is spent and cannot fire again for this instruction.
        for (along in listOf(0.0, 100.0, 200.0, 300.0, 400.0, 500.0, 620.0)) {
            at += 20_000
            core.onFix(fixAlong(along, atMillis = at))
        }
        at += 20_000
        assertTrue(core.onFix(fixAlong(700.0, atMillis = at)).none { it is NavEvent.Announce })

        core.replaceRoute(route())
        assertEquals(NavPhase.NAVIGATING, core.phase)
        at += 1_000
        val afterSwap = core.onFix(fixAlong(620.0, atMillis = at))
        // along restarts from the new line, so the rider re-enters the 200m band.
        assertTrue(abs(core.alongMeters - 620.0) < 1.0, "along was ${core.alongMeters}")
        val announced = afterSwap.filterIsInstance<NavEvent.Announce>()
        assertEquals(1, announced.size, "expected the new route to re-announce, got $afterSwap")
        assertEquals("180m先、右折（国道246号） です", announced.single().text)
    }

    @Test
    fun theNotificationAnswersWhereAndHowFar() {
        val instruction = NavInstruction(2, "国道246号", 0.0, turnAt)
        assertEquals(
            NavNotice("残り1.2km", "200m先 右折（国道246号）"),
            navNotice(NavPhase.NAVIGATING, remainingMeters = 1230.0, instruction, 200.0),
        )
        // Nothing ahead: the destination is the only thing left to say.
        assertEquals(
            NavNotice("残り30m", "このまま進む"),
            navNotice(NavPhase.NAVIGATING, remainingMeters = 30.0, null, null),
        )
        assertEquals(
            NavNotice("ルートから外れました", "残り1.2km・ルートに戻ってください"),
            navNotice(NavPhase.OFF_ROUTE, remainingMeters = 1230.0, instruction, 200.0),
        )
        // While the Worker is being asked for a new line the title says so
        // instead of a remaining distance that is about to be replaced.
        assertEquals(
            "再ルート中",
            navNotice(NavPhase.OFF_ROUTE, remainingMeters = 1230.0, instruction, 200.0, rerouting = true).title,
        )
        assertEquals(NavNotice("到着", "目的地に到着しました"), navNotice(NavPhase.ARRIVED, 0.0, null, null))
    }
}
