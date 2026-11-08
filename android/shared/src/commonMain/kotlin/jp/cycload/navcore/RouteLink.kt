package jp.cycload.navcore

import kotlin.math.abs

/**
 * The `points=lat,lng;lat,lng;…` payload is the single share format for routes:
 * the web planner's `?route=` links and the `cycload://route?points=…` handoff
 * both carry it, so one decoder (mirroring `src/lib/routeShare.js`) covers both
 * entry points. The same gates as the web apply before this ever reaches the
 * snapper: at most 50 waypoints, at most 1km between them.
 */
object RouteLink {
    const val MAX_POINTS = 50
    const val MAX_POINT_SPACING_METERS = 1000.0

    class RouteLinkException(message: String) : Exception(message)

    fun decodePoints(raw: String?): List<GeoPoint> {
        if (raw == null || raw.isEmpty()) throw RouteLinkException("共有できる点がありません")
        val pairs = raw.split(';')
        if (pairs.size < 2 || pairs.size > MAX_POINTS) throw RouteLinkException("共有リンクの形式が正しくありません")
        val points = ArrayList<GeoPoint>(pairs.size)
        for (pair in pairs) {
            val values = pair.split(',')
            if (values.size != 2) throw RouteLinkException("共有リンクの形式が正しくありません")
            val lat = values[0].trim().toDoubleOrNull() ?: throw RouteLinkException("共有リンクの形式が正しくありません")
            val lng = values[1].trim().toDoubleOrNull() ?: throw RouteLinkException("共有リンクの形式が正しくありません")
            if (abs(lat) > 90.0 || abs(lng) > 180.0) throw RouteLinkException("共有リンクの形式が正しくありません")
            val previous = points.lastOrNull()
            if (previous != null && distanceMeters(previous, GeoPoint(lat, lng)) > MAX_POINT_SPACING_METERS) {
                throw RouteLinkException("共有されたルートは点の間隔が1kmを超えているため開けません")
            }
            points.add(GeoPoint(lat, lng))
        }
        return points
    }

    /** Accepts both `cycload://route?points=…` and `https://…?route=…`. */
    fun decodeUri(uri: String): List<GeoPoint> {
        val query = uri.substringAfter('?', "")
        if (query.isEmpty()) throw RouteLinkException("共有リンクの形式が正しくありません")
        for (parameter in query.split('&')) {
            if (parameter.startsWith("points=")) return decodePoints(parameter.substringAfter('='))
            if (parameter.startsWith("route=")) return decodePoints(parameter.substringAfter('='))
        }
        throw RouteLinkException("共有リンクの形式が正しくありません")
    }
}
