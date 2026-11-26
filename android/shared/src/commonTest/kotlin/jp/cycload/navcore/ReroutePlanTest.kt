package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ReroutePlanTest {
    private val a = GeoPoint(35.0000, 139.0)
    private val b = GeoPoint(35.0009, 139.0) // ~100m north
    private val c = GeoPoint(35.0018, 139.0)
    private val d = GeoPoint(35.0027, 139.0)

    @Test
    fun externalRouteKeepsTheWaypointsStillAheadAsVias() {
        val plan = ReroutePlan.external(b, listOf(a, b, c, d))
        assertEquals(b, plan.from)
        assertEquals(listOf(c), plan.vias)
        assertEquals(d, plan.to)
    }

    @Test
    fun passingTheLastIntermediateWaypointLeavesOnlyTheDestination() {
        val plan = ReroutePlan.external(c, listOf(a, b, c, d))
        assertEquals(emptyList(), plan.vias)
        assertEquals(d, plan.to)
    }

    @Test
    fun aFixOnTheDepartureWaypointDoesNotDuplicateIt() {
        val plan = ReroutePlan.external(a, listOf(a, b, c))
        assertEquals(a, plan.from)
        assertEquals(listOf(b), plan.vias)
        assertEquals(c, plan.to)
        assertTrue(plan.vias.none { distanceMeters(plan.from, it) < 1.0 })
    }

    @Test
    fun anAppRouteOnlySendsTheDestination() {
        val plan = ReroutePlan.appDestination(a, d)
        assertEquals(emptyList(), plan.vias)
        assertEquals(d, plan.to)
    }
}
