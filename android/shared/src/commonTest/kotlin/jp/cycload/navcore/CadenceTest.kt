package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class CadenceTest {
    private fun fix(atMillis: Long, speed: Double) =
        Fix(GeoPoint(35.0, 139.0), speedMetersPerSecond = speed, timestampMillis = atMillis)

    @Test
    fun movingKeepsOneFixPerSecondAtHighAccuracy() {
        val tracker = CadenceTracker()
        val policy = tracker.onFix(fix(atMillis = 0, speed = 6.0))
        assertEquals(MOVING_FIX_INTERVAL_MILLIS, policy.intervalMillis)
        assertTrue(policy.highAccuracy)
    }

    @Test
    fun thirtySecondsStationaryRelaxesTheCadence() {
        val tracker = CadenceTracker()
        // Standing still from t=0. At 29s we are still paying for 1Hz: the
        // relaxation is deliberately slower than NavCore's 5s guidance freeze.
        assertEquals(MOVING_FIX_INTERVAL_MILLIS, tracker.onFix(fix(0, 0.0)).intervalMillis)
        assertEquals(MOVING_FIX_INTERVAL_MILLIS, tracker.onFix(fix(29_000, 0.0)).intervalMillis)
        val relaxed = tracker.onFix(fix(30_000, 0.0))
        assertEquals(STATIONARY_FIX_INTERVAL_MILLIS, relaxed.intervalMillis)
        assertFalse(relaxed.highAccuracy)
        // A fix at 1.6m/s means the rider left the light: back to 1Hz.
        val again = tracker.onFix(fix(31_000, 1.6))
        assertEquals(MOVING_FIX_INTERVAL_MILLIS, again.intervalMillis)
        assertTrue(again.highAccuracy)
    }

    @Test
    fun unknownSpeedCountsAsStationarySoAGPSGapDoesNotSpinTheRadio() {
        // Fix.speedMetersPerSecond = 0.0 means "unknown" in this module, which
        // must not be read as "moving fast": it relaxes the cadence rather than
        // requesting 1Hz forever on a device that stopped reporting speed.
        val tracker = CadenceTracker()
        tracker.onFix(fix(0, 0.0))
        assertEquals(STATIONARY_FIX_INTERVAL_MILLIS, tracker.onFix(fix(31_000, 0.0)).intervalMillis)
    }

    @Test
    fun notificationThrottleWaitsForAMinuteOnlyWhileTheScreenIsOff() {
        assertTrue(shouldRefreshNotice(nowMillis = 5_000, lastNoticeMillis = 0, screenOn = false))
        // Screen on: the rider is looking at it, so every fix may redraw.
        assertTrue(shouldRefreshNotice(nowMillis = 5_000, lastNoticeMillis = 4_000, screenOn = true))
        assertFalse(shouldRefreshNotice(nowMillis = 30_000, lastNoticeMillis = 10_000, screenOn = false))
        assertTrue(shouldRefreshNotice(nowMillis = 70_000, lastNoticeMillis = 10_000, screenOn = false))
    }
}
