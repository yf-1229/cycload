package jp.cycload.navapp

import android.content.res.Resources
import java.util.concurrent.TimeUnit
import jp.cycload.navcore.ReportJson
import jp.cycload.navcore.ReportPage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

/** The visible map rectangle, as `GET /api/reports` takes it. */
data class MapBounds(val south: Double, val west: Double, val north: Double, val east: Double) {
    /** Rounded to ~10m so a one-pixel pan does not count as a new viewport. */
    fun key(): String = "%.4f,%.4f,%.4f,%.4f".format(south, west, north, east)
}

/**
 * The report overlay's data source: the existing `GET /api/reports` endpoint,
 * display use only (design spec §4). The app never sends these reports back to
 * the router — the penalty model is assembled server-side from D1 — so a stale
 * fetch can only mis-colour the map, never mis-route the rider.
 *
 * The Worker caps a page at 200 rows and returns `next_cursor`; the overlay
 * draws the first page and does not page further, because a viewport holding
 * more than 200 reports is not a viewport anyone is planning in, and every
 * further page would be another request per pan.
 */
class ReportClient(
    private val endpoint: String,
    private val resources: Resources? = null,
    client: OkHttpClient? = null,
) {
    private val http = client ?: OkHttpClient.Builder().callTimeout(15, TimeUnit.SECONDS).build()

    suspend fun fetch(bounds: MapBounds): Result<ReportPage> = withContext(Dispatchers.IO) {
        if (endpoint.isBlank()) {
            return@withContext Result.failure(
                IllegalStateException(resources?.getString(R.string.report_endpoint_missing) ?: "報告サーバーが設定されていません"),
            )
        }
        val url = (endpoint.trimEnd('/') + "/api/reports").toHttpUrlOrNull()
            ?.newBuilder()
            ?.addQueryParameter("south", bounds.south.toString())
            ?.addQueryParameter("west", bounds.west.toString())
            ?.addQueryParameter("north", bounds.north.toString())
            ?.addQueryParameter("east", bounds.east.toString())
            ?.addQueryParameter("limit", "200")
            ?.build()
            ?: return@withContext Result.failure(
                IllegalStateException(resources?.getString(R.string.report_bad_url) ?: "報告サーバーのURLが正しくありません"),
            )
        runCatching {
            http.newCall(Request.Builder().url(url).get().build()).execute().use { response ->
                val text = response.body?.string() ?: ""
                if (!response.isSuccessful) {
                    throw IllegalStateException(
                        resources?.getString(R.string.report_fetch_failed, response.code)
                            ?: "報告を取得できませんでした（${response.code}）",
                    )
                }
                ReportJson.parsePage(text)
            }
        }
    }
}
