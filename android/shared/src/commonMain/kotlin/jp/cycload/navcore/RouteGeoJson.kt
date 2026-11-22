package jp.cycload.navcore

/**
 * The GeoJSON handed to MapLibre's `GeoJsonSource`. Built as a string here, in
 * commonMain, because the one thing that must not be guessed in the app is the
 * coordinate order: GeoJSON is `[lng, lat]` while every other type in this
 * module is `GeoPoint(lat, lng)`, and a swapped pair drops the line in the
 * Indian Ocean with no error anywhere.
 */
object RouteGeoJson {
    private const val EMPTY = """{"type":"FeatureCollection","features":[]}"""

    /**
     * A LineString as a single-feature FeatureCollection. Fewer than two points
     * yields an empty collection rather than an invalid geometry: MapLibre
     * rejects a one-point LineString outright, and "no line yet" is the normal
     * state while the route is still being fetched.
     */
    fun lineFeatureCollection(points: List<GeoPoint>): String {
        if (points.size < 2) return EMPTY
        val coordinates = points.joinToString(separator = ",") { coordinate(it) }
        return """{"type":"FeatureCollection","features":[{"type":"Feature","properties":{},"geometry":{"type":"LineString","coordinates":[$coordinates]}}]}"""
    }

    /** A single point, used for the destination dot and the long-press candidate. */
    fun pointFeatureCollection(point: GeoPoint): String =
        """{"type":"FeatureCollection","features":[{"type":"Feature","properties":{},"geometry":{"type":"Point","coordinates":${coordinate(point)}}}]}"""

    private fun coordinate(point: GeoPoint): String = "[${point.longitude},${point.latitude}]"
}
