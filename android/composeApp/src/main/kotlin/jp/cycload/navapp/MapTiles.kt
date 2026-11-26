package jp.cycload.navapp

import android.content.Context
import android.util.Log
import jp.cycload.navcore.ByteBudget
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.MapConfig
import jp.cycload.navcore.TilePrefetch
import jp.cycload.navcore.TileSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Cache
import okhttp3.EventListener
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Shared HTTP stack for MapLibre and the prefetcher. One 50MB disk cache is the
 * warm store: OpenFreeMap tiles are served with a ten-year max-age, so a tile
 * fetched here is read by the map without another request. The User-Agent is
 * required by OpenFreeMap and identifies this app, not a generic HTTP client.
 */
object CycloadHttp {
    val userAgent: String = "Cycload/${BuildConfig.VERSION_NAME} (+https://cycload.branchead.com)"

    @Volatile
    private var shared: OkHttpClient? = null

    /**
     * One client (and therefore one disk cache) per process. OkHttp does not
     * support two Cache instances over the same directory, and the activity
     * and NavService both fetch tiles/routes.
     */
    fun create(context: Context): OkHttpClient {
        shared?.let { return it }
        return synchronized(this) {
            shared ?: build(context.applicationContext).also { shared = it }
        }
    }

    private fun build(context: Context): OkHttpClient {
        // Headroom over the 50MB prefetch budget: a full prefetch must not
        // evict its own earliest tiles while it is still writing. The 50MB
        // rule is a download limit, not a disk limit.
        val cacheHeadroom = 16L * 1024 * 1024
        val cache = Cache(File(context.cacheDir, "openfreemap-tiles"), TilePrefetch.MAX_BYTES + cacheHeadroom)
        return OkHttpClient.Builder()
            .cache(cache)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .addInterceptor { chain ->
                chain.proceed(chain.request().newBuilder().header("User-Agent", userAgent).build())
            }
            // Measurement hook for the manual procedure in android/README.md.
            // Debug builds only; release stays quiet.
            .eventListener(object : EventListener() {
                override fun responseHeadersEnd(call: okhttp3.Call, response: okhttp3.Response) {
                    if (BuildConfig.DEBUG) {
                        val source = if (response.cacheResponse != null) "hit" else "network"
                        Log.d("CycloadHttp", "$source ${call.request().url}")
                    }
                }
            })
            .build()
    }
}

/**
 * `GET /api/health` may advertise a different style URL (for example a
 * self-hosted PMTiles style); no APK update is needed. Any failure keeps the
 * bundled default.
 */
class RemoteMapConfig(private val endpoint: String, private val http: OkHttpClient) {
    suspend fun styleUrl(): String? = withContext(Dispatchers.IO) {
        runCatching {
            val request = Request.Builder().url(endpoint.trimEnd('/') + "/api/health").build()
            http.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use null
                MapConfig.styleUrlFromHealth(response.body?.string())
            }
        }.getOrNull()
    }
}

/** Resolves the versioned tile template from the style and its TileJSON. */
class OpenFreeMapTiles(private val http: OkHttpClient) {
    suspend fun tileTemplate(styleUrl: String): String? = withContext(Dispatchers.IO) {
        runCatching {
            val style = get(styleUrl) ?: return@runCatching null
            TileSource.tileTemplateFromStyle(style)?.let { return@runCatching it }
            val tileJsonUrl = TileSource.tileJsonUrl(style) ?: return@runCatching null
            val tileJson = get(tileJsonUrl) ?: return@runCatching null
            TileSource.tileTemplate(tileJson)
        }.getOrNull()
    }

    private fun get(url: String): String? {
        val request = Request.Builder().url(url).build()
        return http.newCall(request).execute().use { response ->
            if (response.isSuccessful) response.body?.string() else null
        }
    }
}

/**
 * Route prefetch inside OpenFreeMap's terms: at most 3,000 tiles OR 50MB per
 * download, at most four parallel requests. Truncation is logged internally
 * only; the rider never sees a warning about background work.
 *
 * The byte budget is reserved chunk by chunk under a mutex, so four in-flight
 * responses cannot collectively pass 50MB even when a tile straddles the cap.
 * A truncated response is not cached and the prefetch stops there.
 */
class TilePrefetcher(private val http: OkHttpClient, private val template: String) {
    private val mutex = Mutex()

    suspend fun prefetch(route: List<GeoPoint>) = withContext(Dispatchers.IO) {
        val planned = TilePrefetch.routeTiles(route)
        val selection = TilePrefetch.select(planned)
        val budget = ByteBudget()
        var completed = 0

        for (batch in TilePrefetch.batches(selection.tiles)) {
            if (budget.exhausted) break
            val results = coroutineScope {
                batch.map { tile -> async { download(tile, budget) } }.awaitAll()
            }
            completed += results.count { it }
        }

        Log.i(
            TAG,
            "prefetch finished planned=${planned.size} requested=${selection.tiles.size} " +
                "completed=$completed bytes=${budget.used} tileLimitDropped=${selection.dropped} " +
                "byteLimitReached=${budget.exhausted}",
        )
    }

    private suspend fun download(tile: TilePrefetch.TileKey, budget: ByteBudget): Boolean {
        val url = template
            .replace("{z}", tile.zoom.toString())
            .replace("{x}", tile.x.toString())
            .replace("{y}", tile.y.toString())
            .replace("{s}", "a")
        return runCatching {
            http.newCall(Request.Builder().url(url).build()).execute().use { response ->
                if (!response.isSuccessful) return false
                val body = response.body ?: return false
                body.byteStream().use { input ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val grant = mutex.withLock { budget.reserve(buffer.size.toLong()) }.toInt()
                        if (grant == 0) return false
                        val read = input.read(buffer, 0, grant)
                        if (read <= 0) {
                            mutex.withLock { budget.refund(grant.toLong()) }
                            break
                        }
                        if (read < grant) mutex.withLock { budget.refund((grant - read).toLong()) }
                    }
                }
                true
            }
        }.getOrDefault(false)
    }

    private companion object {
        const val TAG = "CycloadTilePrefetch"
    }
}
