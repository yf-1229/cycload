package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RouteLinkTest {
    private val tokyoBay = "35.6812,139.7671;35.6820,139.7680;35.6830,139.7690"

    @Test
    fun decodesTheSharedWaypointPayload() {
        val points = RouteLink.decodePoints(tokyoBay)
        assertEquals(3, points.size)
        assertEquals(35.6812, points.first().latitude)
        assertEquals(139.7671, points.first().longitude)
        assertEquals(35.6830, points.last().latitude)
    }

    @Test
    fun decodesBothCycloadSchemeAndWebHttpsLinks() {
        val scheme = RouteLink.decodeUri("cycload://route?points=$tokyoBay")
        val web = RouteLink.decodeUri("https://yf-1229.github.io/cycload/?view=&route=$tokyoBay")
        assertEquals(3, scheme.size)
        assertEquals(3, web.size)
    }

    @Test
    fun rejectsMalformedPayloads() {
        for (raw in listOf(null, "", "35.68,139.76", "a,b;c,d", "35.68,139.76;91,0", "35.68,139.76;0,181", "35.68;139.76")) {
            assertFailsWith<RouteLink.RouteLinkException> { RouteLink.decodePoints(raw) }
        }
    }

    @Test
    fun respectsTheFiftyPointAndOneKilometerGates() {
        val tooMany = (0 until 51).joinToString(";") { "${35.0 + it * 0.00001},${139.0 + it * 0.00001}" }
        assertFailsWith<RouteLink.RouteLinkException> { RouteLink.decodePoints(tooMany) }
        // One degree of latitude is ~111km: way past the 1km gate.
        assertFailsWith<RouteLink.RouteLinkException> { RouteLink.decodePoints("35.0,139.0;36.0,139.0") }
    }

    @Test
    fun aUriWithoutAnyRouteParameterFails() {
        assertFailsWith<RouteLink.RouteLinkException> { RouteLink.decodeUri("https://yf-1229.github.io/cycload/") }
        assertNull(kotlin.runCatching { RouteLink.decodeUri("cycload://route") }.getOrNull())
    }

    @Test
    fun redundantWebSpacedPairStillDecodes() {
        val points = RouteLink.decodePoints(" 35.6812 , 139.7671 ; 35.6820 , 139.7680 ")
        assertTrue(points.size == 2)
    }
}
