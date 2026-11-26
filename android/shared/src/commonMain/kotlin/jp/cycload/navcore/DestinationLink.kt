package jp.cycload.navcore

import kotlin.math.abs

/**
 * Destination handoff from other map apps (§8): `geo:` links and Google Maps
 * URLs carry a coordinate, not a route. The route is then calculated in the
 * app, so the preview's source line says アプリで計算.
 *
 * Only coordinates are read. Short links (maps.app.goo.gl) need a network
 * resolution step and are therefore not guessed at.
 */
object DestinationLink {
    fun decode(uri: String?): GeoPoint? {
        val raw = uri?.trim().orEmpty()
        if (raw.isEmpty()) return null
        val lower = raw.lowercase()
        return when {
            lower.startsWith("geo:") -> geo(raw.substring(4))
            lower.contains("google.") || lower.contains("maps.google.") -> googleMaps(raw)
            else -> null
        }
    }

    private fun geo(rest: String): GeoPoint? {
        val coordinatePart = rest.substringBefore('?').substringBefore('#')
        parsePair(coordinatePart)?.let { point ->
            if (point.latitude != 0.0 || point.longitude != 0.0) return point
        }
        val query = rest.substringAfter('?', "")
        for (parameter in query.split('&', ';')) {
            val value = parameter.substringAfter('=', "")
            when {
                parameter.startsWith("q=") || parameter.startsWith("ll=") || parameter.startsWith("daddr=") ->
                    parsePair(value)?.let { return it }
            }
        }
        return null
    }

    private fun googleMaps(url: String): GeoPoint? {
        val query = url.substringAfter('?', "").substringBefore('#')
        for (parameter in query.split('&')) {
            if (parameter.startsWith("q=") || parameter.startsWith("ll=") ||
                parameter.startsWith("query=") || parameter.startsWith("destination=")
            ) {
                parsePair(parameter.substringAfter('=', ""))?.let { return it }
            }
        }
        // /maps/@35.6812,139.7671,15z/...
        val marker = url.indexOf("@")
        if (marker >= 0) {
            val after = url.substring(marker + 1).substringBefore('/')
            val parts = after.split(',')
            if (parts.size >= 2) parsePair("${parts[0]},${parts[1]}")?.let { return it }
        }
        return null
    }

    private fun parsePair(raw: String): GeoPoint? {
        val cleaned = raw.replace("%2C", ",").replace("%2c", ",").trim().removeSurrounding("(", ")")
        val parts = cleaned.split(',')
        if (parts.size < 2) return null
        val latitude = leadingDouble(parts[0]) ?: return null
        val longitude = leadingDouble(parts[1]) ?: return null
        if (abs(latitude) > 90.0 || abs(longitude) > 180.0) return null
        return GeoPoint(latitude, longitude)
    }

    /** `q=35.6,139.7(東京駅)`: the label after the coordinate is not numeric. */
    private fun leadingDouble(raw: String): Double? {
        val text = raw.trim()
        var end = 0
        while (end < text.length && (text[end].isDigit() || text[end] == '.' || text[end] == '-' ||
                text[end] == '+' || text[end] == 'e' || text[end] == 'E')
        ) {
            end++
        }
        if (end == 0) return null
        return text.substring(0, end).toDoubleOrNull()
    }
}
