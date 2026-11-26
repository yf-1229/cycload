package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class WaypointGuidanceTest {
    @Test
    fun rightAndLeftTurnsBecomeGraphHopperSignsAtTheirAlongDistance() {
        // North 100m, then east 100m (right turn), then south 100m (right).
        val points = listOf(
            GeoPoint(35.0000, 139.0),
            GeoPoint(35.0009, 139.0),
            GeoPoint(35.0009, 139.0011),
            GeoPoint(35.0000, 139.0011),
        )
        val instructions = WaypointGuidance.instructions(points)
        assertEquals(2, instructions.size)
        assertEquals(2, instructions[0].sign)
        assertEquals(2, instructions[1].sign)
        assertTrue(instructions[0].startAlongMeters > 90.0 && instructions[0].startAlongMeters < 110.0)
        assertTrue(instructions[1].startAlongMeters > 190.0 && instructions[1].startAlongMeters < 210.0)
    }

    @Test
    fun straightShapingPointsStaySilent() {
        val points = (0..5).map { GeoPoint(35.0 + it * 0.0009, 139.0) }
        assertTrue(WaypointGuidance.instructions(points).isEmpty())
    }

    @Test
    fun turnsNormaliseAcrossNorth() {
        assertEquals(90.0, WaypointGuidance.normalizedTurn(350.0, 80.0), 0.001)
        assertEquals(-90.0, WaypointGuidance.normalizedTurn(10.0, 280.0), 0.001)
        assertEquals(1, WaypointGuidance.signFor(30.0))
        assertEquals(-1, WaypointGuidance.signFor(-30.0))
        assertEquals(2, WaypointGuidance.signFor(90.0))
        assertEquals(-2, WaypointGuidance.signFor(-90.0))
        assertEquals(3, WaypointGuidance.signFor(170.0))
        assertEquals(-3, WaypointGuidance.signFor(-170.0))
    }
}
