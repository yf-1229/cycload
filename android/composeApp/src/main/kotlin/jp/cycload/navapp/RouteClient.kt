package jp.cycload.navapp

import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.NavRoute
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import android.content.res.Resources

/**
 * Client for POST /api/nav/route. The upstream GraphHopper instance stays
 * private behind the Worker: this client never talks to it directly, matches
 * the design spec §9 (no secrets in the APK), and the 429 responses carry
 * Retry-After so the service can back off.
 */
class RouteClient(
    private val endpoint: String,
    private val personalAvoidStore: PersonalAvoidStore = PersonalAvoidStore(),
    private val resources: Resources? = null,
    client: OkHttpClient? = null,
) {
    // The Worker's own upstream timeout is shorter than this; the call
    // deadline keeps a stalled connection from holding a reroute slot.
    private val http = (client ?: OkHttpClient()).newBuilder()
        .callTimeout(java.time.Duration.ofSeconds(15))
        .build()
    private val json = Json { ignoreUnknownKeys = true }

    /** from, vias, to: the waypoints of a route created on the web planner. */
    suspend fun fetchRoute(waypoints: List<GeoPoint>): Result<NavRoute> {
        if (waypoints.size < 2) return Result.failure(IllegalArgumentException(resources?.getString(R.string.route_need_waypoints) ?: "経由地点が足りません"))
        return fetchRoute(waypoints.first(), waypoints.drop(1).dropLast(1), waypoints.last())
    }

    suspend fun fetchRoute(
        from: GeoPoint,
        vias: List<GeoPoint> = emptyList(),
        to: GeoPoint,
    ): Result<NavRoute> = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            put("profile", "bike")
            putJsonArray("from") { add(from.latitude); add(from.longitude) }
            putJsonArray("to") { add(to.latitude); add(to.longitude) }
            putJsonArray("vias") {
                for (via in vias) {
                    add(buildJsonArray { add(via.latitude); add(via.longitude) })
                }
            }
            putJsonArray("personal_avoid") {
                for (avoid in personalAvoidStore.sections()) {
                    add(buildJsonObject {
                        put("mode", if (avoid.block) "block" else "avoid")
                        putJsonArray("points") {
                            for (point in avoid.points) {
                                add(buildJsonArray { add(point.latitude); add(point.longitude) })
                            }
                        }
                    })
                }
            }
        }.toString().toRequestBody("application/json".toMediaType())

        val request = Request.Builder()
            .url(endpoint.trimEnd('/') + "/api/nav/route")
            .post(body)
            .build()
        runCatching {
            http.newCall(request).execute().use { response ->
                val text = response.body?.string() ?: ""
                if (!response.isSuccessful) {
                    val message = runCatching {
                        val element = json.parseToJsonElement(text)
                        (element as? kotlinx.serialization.json.JsonObject)
                            ?.get("error")?.toString()?.trim('"')
                    }.getOrNull() ?: (resources?.getString(R.string.route_fetch_failed) ?: "経路を取得できませんでした")
                    throw RouteClientException(
                        statusCode = response.code,
                        message = message,
                        retryAfterSeconds = response.header("Retry-After")?.trim()?.toIntOrNull(),
                    )
                }
                NavRoute.fromNavJson(text)
            }
        }
    }

    class RouteClientException(
        val statusCode: Int,
        message: String,
        val retryAfterSeconds: Int? = null,
    ) : Exception(message)
}

/** On-device list of roads this rider never wants to ride; see design spec §5.4. */
class PersonalAvoidStore {
    data class Avoid(val points: List<GeoPoint>, val block: Boolean)

    fun sections(): List<Avoid> {
        // TODO(Phase 5): DataStore-backed persistence, max 100 sections and
        // 20 points each, both enforced by the Worker independently.
        return emptyList()
    }
}
