package jp.cycload.navapp

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.MapConfig
import jp.cycload.navcore.NavRoute
import jp.cycload.navcore.RouteLink
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.maplibre.android.MapLibre
import org.maplibre.android.module.http.HttpRequestUtil

/**
 * Phase 3 skeleton (design spec §12): accepts a route from the web planner —
 * `cycload://route?points=…` or a shared `https://…?route=…` link — shows the
 * MapLibre/OpenFreeMap preview, and prefetches the tiles along the line within
 * OpenFreeMap's published limits. Navigation itself is Phase 4.
 */
class MainActivity : ComponentActivity() {
    private val http by lazy { CycloadHttp.create(this) }
    private var routePoints by mutableStateOf<List<GeoPoint>>(emptyList())
    private var route by mutableStateOf<NavRoute?>(null)
    private var linkError by mutableStateOf<String?>(null)
    private var styleUrl by mutableStateOf(MapConfig.DEFAULT_STYLE_URL)
    private var prefetchJob: Job? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        MapLibre.getInstance(this)
        HttpRequestUtil.setOkHttpClient(http)
        onNewIntent(intent)
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    Box(modifier = Modifier.fillMaxSize()) {
                        CycloadMap(
                            styleUrl = styleUrl,
                            route = routePoints,
                            modifier = Modifier.fillMaxSize(),
                        )
                        Column(
                            modifier = Modifier
                                .align(Alignment.TopStart)
                                .padding(16.dp)
                                .background(Color.White.copy(alpha = 0.92f))
                                .padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            horizontalAlignment = Alignment.Start,
                        ) {
                            when {
                                routePoints.isEmpty() -> Text(
                                    linkError ?: "ルートを受けていません。Webのプランナーで作成したルートを「アプリでナビ」で開くか、共有リンクから開いてください。",
                                )
                                else -> {
                                    Text("ルート: ${routePoints.size}地点")
                                    route?.let { fetched ->
                                        Text("距離 ${(fetched.distanceMeters / 1000 * 10).toInt() / 10.0}km")
                                        Text("考慮した報告 ${fetched.appliedReportIds.size}件")
                                    }
                                    Button(
                                        onClick = { startNavigation() },
                                        enabled = routePoints.size >= 2 && route != null,
                                    ) {
                                        Text("走行開始")
                                    }
                                }
                            }
                        }
                    }
                }
                LaunchedEffect(Unit) {
                    RemoteMapConfig(BuildConfig.API_ENDPOINT, http).styleUrl()?.let { remote ->
                        if (remote != styleUrl) styleUrl = remote
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // Android 12+ deliverability for onNewIntent requires setting the
        // activity as singleTop-like handling; keep the parse identical for
        // both entry paths.
        val uri = intent.dataString ?: return
        val points = try {
            RouteLink.decodeUri(uri)
        } catch (error: RouteLink.RouteLinkException) {
            linkError = error.message ?: "共有リンクを読み込めませんでした"
            return
        }
        routePoints = points
        linkError = null
        prefetchMapTiles(points)
        fetchRoute()
    }

    private fun prefetchMapTiles(points: List<GeoPoint>) {
        if (points.size < 2) return
        val currentStyle = styleUrl
        prefetchJob?.cancel()
        prefetchJob = lifecycleScope.launch {
            val template = OpenFreeMapTiles(http).tileTemplate(currentStyle) ?: return@launch
            TilePrefetcher(http, template).prefetch(points)
        }
    }

    private fun fetchRoute() {
        // Phase 2 wiring: RouteClient posts from/vias/to to
        // POST /api/nav/route and parses paths[0] via NavRoute.fromNavJson.
        // TODO(Phase 3): call RouteClient here and set `route`.
    }

    private fun startNavigation() {
        // TODO(Phase 4): start NavService with the route; the service owns the
        // NavCore session, see the design spec §6.5 and §7.
    }
}
