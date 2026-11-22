package jp.cycload.navcore

/**
 * A place received from another app (design spec §8): `geo:` from a map app or
 * a Google Maps link from a browser. There is no geocoding in v1, so only a
 * coordinate payload is accepted — a place *name* is not something this decoder
 * can turn into a point, and inventing one would put the rider somewhere they
 * did not ask for.
 */
data class Destination(val point: GeoPoint, val label: String?)

object DestinationLink {
    // lat,lng with optional leading minus. Both halves are required; a lone
    // number is a map app's zoom or a place id, not a coordinate.
    private val COORDS = Regex("""(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)""")

    /** Returns null when the link names no usable coordinate. */
    fun parse(uri: String): Destination? {
        val text = uri.trim()
        val scheme = text.substringBefore(':', "").lowercase()
        return when {
            scheme == "geo" -> parseGeo(text.substringAfter(':'))
            scheme == "http" || scheme == "https" -> parseMapsLink(text)
            else -> null
        }
    }

    private fun parseGeo(body: String): Destination? {
        val path = body.substringBefore('?')
        val query = body.substringAfter('?', "")
        val label = labelFrom(query)
        val queryValue = query.split('&')
            .firstOrNull { it.startsWith("q=") || it.startsWith("query=") }
            ?.substringAfter('=')
        // geo:0,0?q=35.68,139.76 is what apps emit when the coordinate lives in
        // the query, so the path pair is only used when it is not null island.
        val fromQuery = queryValue?.let { destinationOrNull(it, label) }
        val fromPath = destinationOrNull(path.substringBefore(';'), label)
        return fromQuery ?: fromPath?.takeIf { it.point != GeoPoint(0.0, 0.0) }
    }

    private fun parseMapsLink(uri: String): Destination? {
        val lower = uri.lowercase()
        // Short links (maps.app.goo.gl, goo.gl/maps) need a network round trip to
        // resolve; refusing is better than silently dropping the destination.
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) return null
        val host = lower.substringAfter("://").substringBefore('/')
        if (!host.endsWith("google.com") && !host.endsWith("google.co.jp")) return null
        val query = uri.substringAfter('?', "")
        val params = query.split('&')
        val label = labelFrom(query)
        val named = params.firstOrNull {
            it.startsWith("q=") || it.startsWith("query=") || it.startsWith("destination=") || it.startsWith("ll=")
        }?.substringAfter('=')
        named?.let { value -> destinationOrNull(value, label)?.let { return it } }
        // /maps/place/東京駅/@35.681,139.767,17z carries the view centre, which
        // is the place the sender was looking at.
        val at = Regex("""@(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)""").find(uri)
        if (at != null) {
            val (lat, lng) = at.destructured
            return destinationOrNull("$lat,$lng", label)
        }
        return null
    }

    /** `q=35.68,139.76(東京駅)` and `q=35.68,139.76` both yield the label. */
    private fun labelFrom(query: String): String? {
        val start = query.indexOf('(')
        val end = query.lastIndexOf(')')
        if (start < 0 || end <= start) return null
        return query.substring(start + 1, end).trim().takeIf { it.isNotEmpty() }
    }

    private fun destinationOrNull(raw: String, label: String?): Destination? {
        val match = COORDS.find(raw) ?: return null
        val (latText, lngText) = match.destructured
        val lat = latText.toDoubleOrNull() ?: return null
        val lng = lngText.toDoubleOrNull() ?: return null
        if (lat < -90.0 || lat > 90.0 || lng < -180.0 || lng > 180.0) return null
        return Destination(GeoPoint(lat, lng), label)
    }
}
