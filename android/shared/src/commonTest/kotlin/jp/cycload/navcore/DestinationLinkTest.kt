package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class DestinationLinkTest {
    @Test
    fun readsGeoLinks() {
        assertEquals(GeoPoint(35.6812, 139.7671), DestinationLink.decode("geo:35.6812,139.7671"))
        assertEquals(GeoPoint(35.6812, 139.7671), DestinationLink.decode("geo:0,0?q=35.6812,139.7671"))
        assertEquals(GeoPoint(35.6812, 139.7671), DestinationLink.decode("geo:0,0?q=35.6812,139.7671(東京駅)"))
    }

    @Test
    fun readsGoogleMapsCoordinates() {
        assertEquals(
            GeoPoint(35.6812, 139.7671),
            DestinationLink.decode("https://www.google.com/maps/@35.6812,139.7671,15z"),
        )
        assertEquals(
            GeoPoint(35.6812, 139.7671),
            DestinationLink.decode("https://maps.google.com/?q=35.6812,139.7671"),
        )
        assertEquals(
            GeoPoint(35.6812, 139.7671),
            DestinationLink.decode("https://www.google.com/maps/search/?api=1&query=35.6812%2C139.7671"),
        )
    }

    @Test
    fun ignoresLinksWithoutCoordinates() {
        for (uri in listOf(null, "", "geo:", "https://example.com/?q=35.6,139.7", "geo:91,0", "geo:35.6;139.7")) {
            assertNull(DestinationLink.decode(uri), uri ?: "null")
        }
    }
}
