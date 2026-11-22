package jp.cycload.navcore

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * A road this rider never wants to ride (design spec §5.4): stored on the
 * device only, sent with each route request, never saved by the Worker.
 *
 * `block` is the rider's own 通行止め (priority 0.0); otherwise it is a strong
 * avoid (0.05). Both are the request's own words — the Worker maps them.
 */
data class PersonalAvoid(val points: List<GeoPoint>, val block: Boolean) {
    val mode: String get() = if (block) "block" else "avoid"
}

object PersonalAvoidLimits {
    /** Both caps are enforced by the Worker as well; these keep the app from asking for a rejection. */
    const val MAX_SECTIONS = 100
    const val MAX_POINTS = 20
    const val MIN_POINTS = 2
}

fun canAddPersonalAvoid(existing: List<PersonalAvoid>): Boolean = existing.size < PersonalAvoidLimits.MAX_SECTIONS

/**
 * Thins a stored report geometry (up to 500 points, 10km) to a personal-avoid
 * section (up to 20). Both ends are kept so the section still covers the whole
 * stretch: dropping the first or last point would leave the end of a blocked
 * road unpenalised, which is exactly the part the rider meant.
 */
fun decimateForPersonalAvoid(
    points: List<GeoPoint>,
    maxPoints: Int = PersonalAvoidLimits.MAX_POINTS,
): List<GeoPoint> {
    if (points.size <= maxPoints) return points
    if (maxPoints < 2) return points.take(1)
    val step = (points.size - 1).toDouble() / (maxPoints - 1)
    val thinned = ArrayList<GeoPoint>(maxPoints)
    for (index in 0 until maxPoints - 1) thinned.add(points[(index * step).toInt()])
    thinned.add(points.last())
    return thinned
}

object PersonalAvoidJson {
    private val json = Json { ignoreUnknownKeys = true }

    fun encode(sections: List<PersonalAvoid>): String = buildJsonArray {
        for (section in sections.take(PersonalAvoidLimits.MAX_SECTIONS)) {
            add(buildJsonObject {
                put("mode", section.mode)
                put("points", buildJsonArray {
                    for (point in section.points.take(PersonalAvoidLimits.MAX_POINTS)) {
                        add(buildJsonArray {
                            add(point.latitude)
                            add(point.longitude)
                        })
                    }
                })
            })
        }
    }.toString()

    /**
     * Anything unusable is dropped rather than repaired: a section with one
     * point or a bad coordinate is not a road, and guessing its other end would
     * block a street the rider never marked.
     */
    fun decode(text: String): List<PersonalAvoid> {
        val array = runCatching { json.parseToJsonElement(text).jsonArray }.getOrNull() ?: return emptyList()
        val sections = ArrayList<PersonalAvoid>()
        for (element in array) {
            val entry = element as? JsonObject ?: continue
            val block = (entry["mode"] as? JsonPrimitive)?.content == "block"
            val rawPoints = entry["points"] as? JsonArray ?: continue
            val points = ArrayList<GeoPoint>(rawPoints.size)
            for (point in rawPoints) {
                val pair = point as? JsonArray ?: continue
                if (pair.size < 2) continue
                val lat = pair[0].jsonPrimitive.content.toDoubleOrNull() ?: continue
                val lng = pair[1].jsonPrimitive.content.toDoubleOrNull() ?: continue
                if (lat.isFinite() && lng.isFinite() && lat >= -90.0 && lat <= 90.0 && lng >= -180.0 && lng <= 180.0) {
                    points.add(GeoPoint(lat, lng))
                }
            }
            if (points.size < PersonalAvoidLimits.MIN_POINTS) continue
            sections.add(PersonalAvoid(points.take(PersonalAvoidLimits.MAX_POINTS), block))
        }
        return sections.take(PersonalAvoidLimits.MAX_SECTIONS)
    }
}
