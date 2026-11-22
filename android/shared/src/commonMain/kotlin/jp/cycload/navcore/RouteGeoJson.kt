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

/**
 * The report overlay's GeoJSON, one collection per difficulty so each level is a
 * separate MapLibre layer (and therefore its own colour, even when two levels
 * share a street segment).
 *
 * Every feature carries `id` so a tap can name the report it hit:
 * `queryRenderedFeatures` returns geometry and properties, not the app's model,
 * and matching by coordinates would break the moment two reports share a point.
 */
object ReportGeoJson {
    private const val EMPTY = """{"type":"FeatureCollection","features":[]}"""

    fun featureCollection(reports: List<RoadReport>, difficulty: Int): String {
        val lines = reports.filter { it.isRoad && it.difficulty == difficulty && it.points.size >= 2 }
        if (lines.isEmpty()) return EMPTY
        val features = lines.joinToString(separator = ",") { report ->
            val coordinates = report.points.joinToString(separator = ",") { "[${it.longitude},${it.latitude}]" }
            """{"type":"Feature","properties":{"id":"${escape(report.id)}"},"geometry":{"type":"LineString","coordinates":[$coordinates]}}"""
        }
        return """{"type":"FeatureCollection","features":[$features]}"""
    }

    /** Report ids are UUIDs from D1, but the string still goes through JSON quoting. */
    private fun escape(value: String): String = value.replace("\\", "\\\\").replace("\"", "\\\"")
}
