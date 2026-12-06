package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ReportsTest {
    @Test
    fun parsesBothGeometryShapesAndTheClampedDifficulty() {
        val page = ReportJson.parsePage(
            """
            {
              "reports": [
                {
                  "id": "a", "difficulty": 3, "report_type": "road",
                  "road_geometry": [[35.0, 139.0], [35.001, 139.0]],
                  "confirmation_count": 2, "last_confirmed_at": "2026-11-20T00:00:00Z"
                },
                {
                  "id": "b", "difficulty": 9, "report_type": "road",
                  "road_geometry": { "points": [[35.0, 139.0], [35.002, 139.0]], "usage_label": "unused" }
                },
                { "id": "c", "difficulty_level": 1, "report_type": "information", "category": "water" }
              ],
              "next_cursor": "abc"
            }
            """.trimIndent(),
        )
        assertEquals(3, page.reports.size)
        assertEquals("abc", page.nextCursor)
        assertEquals(listOf(GeoPoint(35.0, 139.0), GeoPoint(35.001, 139.0)), page.reports[0].points)
        assertEquals(2, page.reports[0].confirmationCount)
        assertEquals("2026-11-20T00:00:00Z", page.reports[0].lastConfirmedAt)
        // A difficulty outside 0..4 is clamped, never trusted as-is.
        assertEquals(4, page.reports[1].difficulty)
        assertEquals(2, page.reports[1].points.size)
        // An information report carries no geometry and is not a road.
        assertFalse(page.reports[2].isRoad)
        assertTrue(page.reports[2].points.isEmpty())
        assertEquals(1, page.reports[2].difficulty)
    }

    @Test
    fun dropsMalformedPointsAndReportIds() {
        val points = ReportJson.parseGeometry(
            kotlinx.serialization.json.Json.parseToJsonElement(
                """[[35.0, 139.0], [null, 139.0], [95.0, 139.0], [35.0], ["a", "b"], [35.5, 139.5]]""",
            ),
        )
        // Leaflet throws on NaN and MapLibre silently drops the whole geometry,
        // so a bad pair is dropped here rather than shipped to either.
        assertEquals(listOf(GeoPoint(35.0, 139.0), GeoPoint(35.5, 139.5)), points)
        assertEquals(null, ReportJson.parseReport(null))
        assertEquals(0, ReportJson.parsePage("""{"reports":[]}""").reports.size)
    }

    @Test
    fun levelsMatchTheWebPalette() {
        assertEquals("#16803c", difficultyInfo(0).color)
        assertEquals("#111111", difficultyInfo(4).color)
        // Out-of-range input is clamped rather than indexed out of the list.
        assertEquals("通れない", difficultyInfo(7).label)
    }
}
