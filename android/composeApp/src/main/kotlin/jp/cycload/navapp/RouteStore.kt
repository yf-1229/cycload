package jp.cycload.navapp

import android.content.Context
import java.io.File
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.NavRoute
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

data class StoredRoute(val waypoints: List<GeoPoint>, val route: NavRoute, val routeJson: String)

/**
 * The route a ride is running on, written to the app's own files directory, so
 * a `START_STICKY` restart of the service after the process was killed comes
 * back with the line still on screen instead of silence. It also keeps the raw
 * Worker JSON rather than re-serialising `NavRoute`, because that text is the
 * only copy of the field set the app does not model (instructions' extra
 * attributes), and re-deriving it would invent data.
 *
 * Nothing here leaves the device: the waypoints came in through an intent and
 * the geometry came back from the Worker.
 */
class RouteStore(context: Context) {
    private val file = File(context.filesDir, FILE_NAME)

    fun save(waypoints: List<GeoPoint>, routeJson: String) {
        val payload = buildJsonObject {
            put("route_json", routeJson)
            put("waypoints", buildJsonArray {
                for (point in waypoints) {
                    add(buildJsonArray {
                        add(point.latitude)
                        add(point.longitude)
                    })
                }
            })
        }
        runCatching { file.writeText(payload.toString()) }
    }

    fun load(): StoredRoute? = runCatching {
        if (!file.exists()) return null
        val root = Json.parseToJsonElement(file.readText()).jsonObject
        val routeJson = root["route_json"]?.jsonPrimitive?.content ?: return null
        val waypoints = (root["waypoints"] as? JsonArray)?.map { element ->
            val pair = element.jsonArray
            GeoPoint(pair[0].jsonPrimitive.content.toDouble(), pair[1].jsonPrimitive.content.toDouble())
        } ?: return null
        if (waypoints.size < 2) return null
        StoredRoute(waypoints = waypoints, route = NavRoute.fromNavJson(routeJson), routeJson = routeJson)
    }.getOrNull()

    fun clear() {
        runCatching { file.delete() }
    }

    private companion object {
        const val FILE_NAME = "navigation_session.json"
    }
}
