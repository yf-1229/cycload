package jp.cycload.navcore

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * One road report as the map and the route preview need it: the geometry to
 * draw, the difficulty to colour it, and enough text to show what it says.
 *
 * The app never uses this data for routing — the Worker assembles the penalty
 * model from D1 (design spec §4) — so this is a display model and nothing here
 * feeds the router.
 */
data class RoadReport(
    val id: String,
    val difficulty: Int,
    val reportType: String,
    val category: String?,
    val title: String?,
    val description: String?,
    // At least two finite points, or empty when the stored geometry is unusable
    // (an information report, or a legacy row whose JSON did not parse).
    val points: List<GeoPoint>,
    val confirmationCount: Int,
    val lastConfirmedAt: String?,
) {
    val isRoad: Boolean get() = reportType == "road"
}

data class ReportPage(val reports: List<RoadReport>, val nextCursor: String?)

/**
 * `GET /api/reports` parsing. `road_geometry` arrives as parsed JSON — a plain
 * array or `{ points, usage_label }` — and every point is checked, because
 * Leaflet is not the only thing that throws on NaN: MapLibre drops the whole
 * geometry when a coordinate is not finite, which would silently lose a report
 * instead of showing it in the wrong place.
 */
object ReportJson {
    private val json = Json { ignoreUnknownKeys = true }

    fun parsePage(text: String): ReportPage {
        val root = json.parseToJsonElement(text).jsonObject
        val array = root["reports"] as? JsonArray ?: JsonArray(emptyList())
        val reports = array.mapNotNull { element -> parseReport(element as? JsonObject) }
        val cursor = (root["next_cursor"] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content
        return ReportPage(reports, cursor)
    }

    fun parseReport(element: JsonObject?): RoadReport? {
        if (element == null) return null
        val id = (element["id"] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: return null
        val reportType = (element["report_type"] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: "road"
        val difficulty = (element["difficulty"] as? JsonPrimitive)?.intOrNull
            ?: (element["difficulty_level"] as? JsonPrimitive)?.intOrNull
            ?: 0
        return RoadReport(
            id = id,
            difficulty = difficulty.coerceIn(0, 4),
            reportType = reportType,
            category = (element["category"] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content,
            title = (element["title"] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content,
            description = (element["description"] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content,
            points = parseGeometry(element["road_geometry"]),
            confirmationCount = (element["confirmation_count"] as? JsonPrimitive)?.intOrNull ?: 0,
            lastConfirmedAt = (element["last_confirmed_at"] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content,
        )
    }

    /** Accepts `[[lat, lng], …]` and `{ points: [[lat, lng], …] }`. */
    fun parseGeometry(raw: kotlinx.serialization.json.JsonElement?): List<GeoPoint> {
        val array = when (raw) {
            is JsonArray -> raw
            is JsonObject -> raw["points"] as? JsonArray
            else -> null
        } ?: return emptyList()
        val points = ArrayList<GeoPoint>(array.size)
        for (element in array) {
            val pair = (element as? JsonArray) ?: continue
            if (pair.size < 2) continue
            val lat = (pair[0] as? JsonPrimitive)?.content?.toDoubleOrNull() ?: continue
            val lng = (pair[1] as? JsonPrimitive)?.content?.toDoubleOrNull() ?: continue
            if (!lat.isFinite() || !lng.isFinite() || lat < -90.0 || lat > 90.0 || lng < -180.0 || lng > 180.0) continue
            points.add(GeoPoint(lat, lng))
        }
        return points
    }
}

/** The five difficulty levels, in the web app's colours (`src/lib/difficulty.js`). */
data class DifficultyLevel(val value: Int, val label: String, val description: String, val color: String)

val DIFFICULTY_LEVELS = listOf(
    DifficultyLevel(0, "快適", "問題なく走れる", "#16803c"),
    DifficultyLevel(1, "注意", "少し気をつける", "#eab308"),
    DifficultyLevel(2, "避けたい", "不慣れなら別ルート", "#ea6a0a"),
    DifficultyLevel(3, "押し歩き", "乗って通るのは危険", "#dc2626"),
    DifficultyLevel(4, "通れない", "通行止め・自転車禁止", "#111111"),
)

fun difficultyInfo(value: Int): DifficultyLevel = DIFFICULTY_LEVELS[value.coerceIn(0, 4)]
