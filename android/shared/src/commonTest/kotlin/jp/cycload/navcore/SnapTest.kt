package jp.cycload.navcore

import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SnapTest {
    // ~111m per 0.001° of latitude; a straight east line in the Tokyo area keeps
    // the math legible. Longitude degrees near lat 35 are ~91.2km.
    private val line = listOf(
        GeoPoint(35.0, 139.0),
        GeoPoint(35.0, 139.01),
        GeoPoint(35.0, 139.02),
    )

    @Test
    fun crossTrackAndAlongOnAStraightLine() {
        val snapper = RouteSnapper(line)
        // 0.0003° north of the middle of the first segment.
        val snap = snapper.windowedSnap(GeoPoint(35.0003, 139.005), nearAlong = null)
        assertClose(33.4, snap.crossTrackMeters, 1.0)
        assertClose(456.0, snap.alongMeters, 5.0)
        assertEquals(0, snap.segmentIndex)
    }

    @Test
    fun theWindowPrefersTheLegNearTheCurrentPosition() {
        // A self-crossing route: out, then back on a parallel line offset by
        // 0.0001° (~11m) so both legs project onto each other. Without the
        // window preference, the nearest-segment match coerces along backwards.
        val cross = listOf(
            GeoPoint(35.0000, 139.00),
            GeoPoint(35.0000, 139.02),
            GeoPoint(35.0001, 139.02),
            GeoPoint(35.0001, 139.00),
        )
        val snapper = RouteSnapper(cross)
        // Riding the second leg westbound, roughly at its halfway point, with
        // the GPS fix drifting 1m onto the first leg's side of the corridor:
        // the raw nearest match then coerces along backwards onto the first
        // leg, which is exactly the case the window exists to prevent.
        val onSecondLeg = GeoPoint(35.00001, 139.008)
        val snap = snapper.windowedSnap(onSecondLeg, nearAlong = snapper.totalMeters - 911.0)
        assertTrue(snap.alongMeters > snapper.totalMeters - 1400.0, "expected the second leg, got along=${snap.alongMeters}")
        val withoutWindow = snapper.windowedSnap(onSecondLeg, nearAlong = null)
        assertTrue(withoutWindow.alongMeters < snap.alongMeters, "the window must beat the raw nearest match")
    }

    @Test
    fun pointAtInterpolatesAndClampsAlongThePath() {
        val snapper = RouteSnapper(line)
        val quarter = snapper.pointAt(snapper.totalMeters / 4.0)
        assertClose(139.005, quarter.longitude, 0.0002)
        assertEquals(35.0, quarter.latitude)
        assertEquals(GeoPoint(35.0, 139.0), snapper.pointAt(-5.0))
        assertEquals(GeoPoint(35.0, 139.02), snapper.pointAt(snapper.totalMeters * 2.0))
    }

    private fun assertClose(expected: Double, actual: Double, tolerance: Double) {
        assertTrue(abs(expected - actual) <= tolerance, "expected ~$expected, got $actual")
    }
}
