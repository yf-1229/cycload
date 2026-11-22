package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PersonalAvoidTest {
    @Test
    fun decimationKeepsBothEndsUnderThePointCap() {
        val long = (0..499).map { GeoPoint(35.0 + it * 0.0001, 139.0) }
        val thinned = decimateForPersonalAvoid(long)
        assertEquals(PersonalAvoidLimits.MAX_POINTS, thinned.size)
        // The ends must survive: a section that stops short leaves the last
        // stretch of the avoided road unpenalised.
        assertEquals(long.first(), thinned.first())
        assertEquals(long.last(), thinned.last())
        // Already short enough: untouched, no copying surprises.
        assertEquals(long.take(5), decimateForPersonalAvoid(long.take(5)))
    }

    @Test
    fun encodeDecodeRoundTripKeepsTheModeAndDropsUnusableSections() {
        val avoid = PersonalAvoid(listOf(GeoPoint(35.0, 139.0), GeoPoint(35.001, 139.0)), block = false)
        val block = PersonalAvoid(listOf(GeoPoint(35.1, 139.1), GeoPoint(35.101, 139.1)), block = true)
        val decoded = PersonalAvoidJson.decode(PersonalAvoidJson.encode(listOf(avoid, block)))
        assertEquals(2, decoded.size)
        assertEquals("avoid", decoded[0].mode)
        assertEquals("block", decoded[1].mode)
        assertEquals(block.points, decoded[1].points)

        // A single point is not a road, and a broken coordinate is not a point:
        // both are dropped rather than guessed at.
        val damaged = """[{"mode":"avoid","points":[[35.0,139.0]]},{"mode":"block","points":[[95.0,139.0],[35.1,139.1]]},{"mode":"stop","points":[[35.2,139.2],[35.3,139.3]]}]"""
        val kept = PersonalAvoidJson.decode(damaged)
        assertEquals(1, kept.size)
        // An unknown mode is not a block; it becomes a plain avoid.
        assertFalse(kept[0].block)
        assertTrue(PersonalAvoidJson.decode("not json").isEmpty())
    }

    @Test
    fun theSectionCapIsEnforcedBeforeTheRequestIsBuilt() {
        val full = List(PersonalAvoidLimits.MAX_SECTIONS) {
            PersonalAvoid(listOf(GeoPoint(35.0, 139.0), GeoPoint(35.001, 139.0)), block = false)
        }
        assertFalse(canAddPersonalAvoid(full))
        assertTrue(canAddPersonalAvoid(full.drop(1)))
        // Encoding never emits more than the Worker accepts.
        val encoded = PersonalAvoidJson.encode(full + full)
        assertEquals(PersonalAvoidLimits.MAX_SECTIONS, PersonalAvoidJson.decode(encoded).size)
    }
}
