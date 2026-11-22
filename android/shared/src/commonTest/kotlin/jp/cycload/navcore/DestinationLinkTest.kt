package jp.cycload.navcore

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class DestinationLinkTest {
    @Test
    fun readsTheGeoUriAnAndroidMapAppEmits() {
        assertEquals(
            Destination(GeoPoint(35.681236, 139.767125), null),
            DestinationLink.parse("geo:35.681236,139.767125"),
        )
        // The coordinate in the query, with the sender's label in parentheses.
        assertEquals(
            Destination(GeoPoint(35.681236, 139.767125), "東京駅"),
            DestinationLink.parse("geo:0,0?q=35.681236,139.767125(東京駅)"),
        )
        // geo:35.68,139.76;z=17 — the zoom suffix is not part of the pair.
        assertEquals(
            Destination(GeoPoint(35.68, 139.76), null),
            DestinationLink.parse("geo:35.68,139.76;z=17"),
        )
    }

    @Test
    fun readsGoogleMapsLinksButNeverGuessesAPlaceName() {
        assertEquals(
            Destination(GeoPoint(35.68, 139.76), null),
            DestinationLink.parse("https://www.google.com/maps?q=35.68,139.76"),
        )
        // A /place/ URL carries the coordinate after @; the name in the path is
        // percent-encoded and stays unused, so no label comes back.
        assertEquals(
            Destination(GeoPoint(35.681, 139.767), null),
            DestinationLink.parse("https://www.google.com/maps/place/x/@35.681,139.767,17z/data=!3m1"),
        )
        assertEquals(
            Destination(GeoPoint(35.68, 139.76), null),
            DestinationLink.parse("https://maps.google.com/?ll=35.68,139.76"),
        )
        // A name is not a coordinate and v1 has no geocoder (§1 非目的).
        assertNull(DestinationLink.parse("geo:0,0?q=東京駅"))
        assertNull(DestinationLink.parse("https://www.google.com/maps?q=東京駅"))
        // A short link needs the network to resolve; refusing beats dropping it silently.
        assertNull(DestinationLink.parse("https://maps.app.goo.gl/abcdef"))
        assertNull(DestinationLink.parse("https://example.com/maps?q=35.68,139.76"))
        assertNull(DestinationLink.parse("not a link"))
        // A query with only one number is not a pair; the path pair is used.
        assertEquals(Destination(GeoPoint(1.0, 2.0), null), DestinationLink.parse("geo:1,2?q=35.68"))
        // Out of range: a bad pair must not become a point near the poles.
        assertNull(DestinationLink.parse("geo:135.0,139.0"))
    }
}
