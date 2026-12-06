package jp.cycload.navcore

import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ReportCorridorTest {
    // A 2km line running north.
    private val route = (0..20).map { GeoPoint(35.0 + it * 0.00089832, 139.0) }

    private fun report(vararg points: Pair<Double, Double>) = RoadReport(
        id = "r-1",
        difficulty = 2,
        reportType = "road",
        category = null,
        title = null,
        description = null,
        points = points.map { GeoPoint(it.first, it.second) },
        confirmationCount = 1,
        lastConfirmedAt = null,
    )

    @Test
    fun aReportOnTheLineIsCounted() {
        // Same street: the report's trace sits exactly on the route.
        val onLine = report(35.005 to 139.0, 35.006 to 139.0)
        assertTrue(linesWithin(route, onLine.points))
        assertEquals(1, reportsOnRoute(route, listOf(onLine)).size)
    }

    @Test
    fun aParallelStreetABlockAwayIsNot() {
        // ~110m east: the next street over, not this one.
        val parallel = report(35.005 to 139.0013, 35.006 to 139.0013)
        assertFalse(linesWithin(route, parallel.points))
        assertTrue(reportsOnRoute(route, listOf(parallel)).isEmpty())
    }

    @Test
    fun aDenseRouteIsSampledWithoutLosingTheReport() {
        // 500 points on a diagonal, the ceiling a stored road report allows. The
        // cell-sampling test the map uses for aggregation measured false on
        // exactly this shape, which is why the corridor exists.
        val dense = (0..499).map { GeoPoint(35.0 + it * 0.0001, 139.0 + it * 0.0001) }
        val onIt = report(35.0200 to 139.0200, 35.0205 to 139.0205)
        assertTrue(linesWithin(dense, onIt.points))
    }

    @Test
    fun aReportThatStraddlesTheLineWithoutAVertexNearItStillCounts() {
        // The report's endpoints are ~600m either side of the heading; only the
        // crossing puts it on the line, which is the case a vertex-to-vertex
        // test misses on coarse data.
        val straddling = report(35.0040 to 138.9930, 35.0040 to 139.0070)
        assertTrue(straddling.points.all { abs(it.longitude - 139.0) > 0.005 })
        assertTrue(linesWithin(route, straddling.points))
    }

    @Test
    fun informationReportsAreNeverObstacles() {
        val tap = RoadReport(
            id = "i-1",
            difficulty = 4,
            reportType = "information",
            category = "water",
            title = "給水",
            description = null,
            points = listOf(GeoPoint(35.005, 139.0), GeoPoint(35.005, 139.0)),
            confirmationCount = 3,
            lastConfirmedAt = null,
        )
        assertTrue(reportsOnRoute(route, listOf(tap)).isEmpty())
    }

    @Test
    fun minDifficultyKeepsNotesOutOfTheCount() {
        val note = report(35.005 to 139.0, 35.006 to 139.0).copy(difficulty = 1)
        val blocked = report(35.01 to 139.0, 35.011 to 139.0).copy(difficulty = 4, id = "r-2")
        val all = reportsOnRoute(route, listOf(note, blocked))
        assertEquals(2, all.size)
        // Most severe first.
        assertEquals(4, all.first().difficulty)
        val serious = reportsOnRoute(route, listOf(note, blocked), minDifficulty = 2)
        assertEquals(listOf("r-2"), serious.map { it.report.id })

        val summary = routeReportSummary(route, listOf(note, blocked))
        assertEquals(2, summary.total)
        assertEquals(1, summary.blocking)
        assertEquals(listOf(4 to 1, 1 to 1), summary.counts.map { it.first.value to it.second })
    }
}
