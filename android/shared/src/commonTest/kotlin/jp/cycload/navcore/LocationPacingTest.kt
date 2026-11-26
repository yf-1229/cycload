package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class LocationPacingTest {
    private fun at(seconds: Double) = (seconds * 1000).toLong()

    @Test
    fun movesAtOneHertzAndFallsBackAfterThirtyStationarySeconds() {
        val pacing = LocationPacing()
        assertEquals(LocationPace(LocationMode.MOVING, 1_000, LocationPriority.HIGH_ACCURACY), pacing.current())
        assertNull(pacing.onFix(at(0.0), 5.0))
        assertNull(pacing.onFix(at(10.0), 0.0))
        assertNull(pacing.onFix(at(39.0), 0.0))
        assertEquals(
            LocationPace(LocationMode.STATIONARY, 5_000, LocationPriority.BALANCED),
            pacing.onFix(at(40.0), 0.0),
        )
        // Still stationary: no further restart.
        assertNull(pacing.onFix(at(45.0), 0.0))
        assertEquals(
            LocationPace(LocationMode.MOVING, 1_000, LocationPriority.HIGH_ACCURACY),
            pacing.onFix(at(46.0), 3.0),
        )
    }

    @Test
    fun pausingDropsToTenSecondsUntilResumed() {
        val pacing = LocationPacing()
        pacing.onFix(at(0.0), 5.0)
        assertEquals(LocationPace(LocationMode.PAUSED, 10_000, LocationPriority.BALANCED), pacing.pause())
        // Fixes keep arriving while paused but do not override the pause.
        assertNull(pacing.onFix(at(20.0), 0.0))
        assertEquals(LocationMode.PAUSED, pacing.mode)
        assertEquals(LocationPace(LocationMode.MOVING, 1_000, LocationPriority.HIGH_ACCURACY), pacing.resume())
    }
}
