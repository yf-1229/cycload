package jp.cycload.navcore

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

data class NavInstruction(
    val sign: Int,
    val streetName: String?,
    val distanceMeters: Double,
    // Along-path distance where the maneuver takes effect, interpolated from
    // the GraphHopper `interval` start index against the route's cumulative
    // point distances.
    val startAlongMeters: Double,
)

data class NavRoute(
    val points: List<GeoPoint>,
    val distanceMeters: Double,
    val timeSeconds: Double,
    val instructions: List<NavInstruction>,
    // Which community reports the Worker actually built into the routing
    // model for this route — shown as 考慮した報告 N件 per design spec §5.5.
    val appliedReportIds: List<String>,
) {
    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /**
         * Parses `paths[0]` of POST /api/nav/route. The Worker always requests
         * `points_encoded=false`, so `points` is a GeoJSON LineString of
         * [lng, lat] pairs; instructions carry turn `sign` values in
         * GraphHopper's encoding. `applied_report_ids` is the Worker's own
         * extension and may be absent on older deployments.
         */
        fun fromNavJson(text: String): NavRoute {
            val element = json.parseToJsonElement(text).jsonObject
            val geometry = element["points"]?.jsonObject ?: error("経路に形状がありません")
            val coordinates = geometry["coordinates"]?.jsonArray ?: error("経路に座標がありません")
            val points = ArrayList<GeoPoint>(coordinates.size)
            for (coordinate in coordinates) {
                val pair = coordinate.jsonArray
                points.add(GeoPoint(latitude = pair[1].jsonPrimitive.double, longitude = pair[0].jsonPrimitive.double))
            }
            if (points.size < 2) error("経路が短すぎます")

            val cumulative = cumulativeDistances(points)
            val instructions = ArrayList<NavInstruction>()
            val rawInstructions = element["instructions"] as? JsonArray ?: JsonArray(emptyList())
            for (raw in rawInstructions) {
                val instruction = raw.jsonObject
                val sign = instruction["sign"]?.jsonPrimitive?.int ?: 0
                val street = (instruction["street_name"] as? JsonPrimitive)?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.content
                val distance = instruction["distance"]?.jsonPrimitive?.double ?: 0.0
                val interval = instruction["interval"]?.jsonArray
                val startIndex = interval?.firstOrNull()?.jsonPrimitive?.int ?: 0
                val startAlong = if (startIndex in cumulative.indices) cumulative[startIndex] else 0.0
                instructions.add(NavInstruction(sign, street, distance, startAlong))
            }
            val applied = (element["applied_report_ids"] as? JsonArray)
                ?.mapNotNull { (it as? JsonPrimitive)?.content }
                ?: emptyList()
            return NavRoute(
                points = points,
                distanceMeters = element["distance"]?.jsonPrimitive?.double ?: cumulative.last(),
                // GraphHopper reports `time` in milliseconds; the UI's estimate
                // helper and the design spec speak in seconds.
                timeSeconds = (element["time"]?.jsonPrimitive?.double ?: 0.0) / 1000.0,
                instructions = instructions,
                appliedReportIds = applied,
            )
        }
    }
}
