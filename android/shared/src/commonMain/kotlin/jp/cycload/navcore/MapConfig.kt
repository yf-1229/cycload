package jp.cycload.navcore

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Map source configuration. The style URL is shipped as a default and can be
 * replaced by the Worker's `/api/health` features, so moving to a self-hosted
 * PMTiles style does not require a new APK.
 */
object MapConfig {
    const val DEFAULT_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty"

    fun styleUrlFromHealth(body: String?): String? {
        if (body.isNullOrBlank()) return null
        return runCatching {
            val features = Json.parseToJsonElement(body).jsonObject["features"]?.jsonObject
            features?.get("map_style_url")?.jsonPrimitive?.contentOrNull
        }.getOrNull()?.takeIf { it.startsWith("https://") }
    }
}

/**
 * Resolution of the vector-tile template from the style and its TileJSON: the
 * OpenFreeMap planet path carries a build stamp that changes weekly, so the
 * template must be read at runtime rather than hardcoded.
 */
object TileSource {
    fun tileJsonUrl(styleJson: String?): String? {
        if (styleJson.isNullOrBlank()) return null
        return runCatching {
            val sources = Json.parseToJsonElement(styleJson).jsonObject["sources"]?.jsonObject
            sources?.values?.firstNotNullOfOrNull { source ->
                val entry = source.jsonObject
                if (entry["type"]?.jsonPrimitive?.contentOrNull != "vector") return@firstNotNullOfOrNull null
                entry["url"]?.jsonPrimitive?.contentOrNull
            }
        }.getOrNull()?.takeIf { it.startsWith("https://") }
    }

    /**
     * A self-hosted style may name its HTTP tile template directly instead of
     * pointing at a TileJSON document; prefetch must keep working after the
     * style URL moves.
     */
    fun tileTemplateFromStyle(styleJson: String?): String? {
        if (styleJson.isNullOrBlank()) return null
        return runCatching {
            val sources = Json.parseToJsonElement(styleJson).jsonObject["sources"]?.jsonObject
            sources?.values?.firstNotNullOfOrNull { source ->
                val entry = source.jsonObject
                if (entry["type"]?.jsonPrimitive?.contentOrNull != "vector") return@firstNotNullOfOrNull null
                entry["tiles"]?.jsonArray?.firstOrNull()?.jsonPrimitive?.contentOrNull
            }
        }.getOrNull()?.takeIf(::isUsableTemplate)
    }

    fun tileTemplate(tileJson: String?): String? {
        if (tileJson.isNullOrBlank()) return null
        return runCatching {
            val tiles = Json.parseToJsonElement(tileJson).jsonObject["tiles"]?.jsonArray
            tiles?.firstOrNull()?.jsonPrimitive?.contentOrNull
        }.getOrNull()?.takeIf(::isUsableTemplate)
    }

    private fun isUsableTemplate(url: String): Boolean =
        url.startsWith("https://") && url.contains("{z}") && url.contains("{x}") && url.contains("{y}")
}
