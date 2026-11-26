package jp.cycload.navapp

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.Tasks
import jp.cycload.navcore.DestinationLink
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.MapConfig
import jp.cycload.navcore.NavRoute
import jp.cycload.navcore.RouteLink
import jp.cycload.navcore.WaypointGuidance
import jp.cycload.navcore.estimatedBikeSeconds
import jp.cycload.navcore.formatDistance
import jp.cycload.navcore.formatEstimate
import jp.cycload.navcore.pathDistanceMeters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.maplibre.android.MapLibre
import org.maplibre.android.module.http.HttpRequestUtil
import java.util.concurrent.TimeUnit

/**
 * Phase 3/4 app shell (design spec §4.1, §8, §12). Two entry points converge
 * on one preview: a long-press destination calls POST /api/nav/route, while a
 * shared `?route=` / `cycload://route?points=` link is authoritative and is
 * measured, never recalculated. Navigation itself is owned by NavService; this
 * activity only sends intents and reads NavSession.state (§6.5).
 */
class MainActivity : ComponentActivity() {
    private val http by lazy { CycloadHttp.create(this) }
    private val routeClient by lazy { RouteClient(BuildConfig.API_ENDPOINT, client = http) }
    private val fused by lazy { LocationServices.getFusedLocationProviderClient(this) }

    private var preview by mutableStateOf<PreviewRoute?>(null)
    private var destination by mutableStateOf<GeoPoint?>(null)
    private var notice by mutableStateOf<String?>(null)
    private var planning by mutableStateOf(false)
    private var styleUrl by mutableStateOf(MapConfig.DEFAULT_STYLE_URL)
    private var batteryOptimized by mutableStateOf(true)
    private var overview by mutableStateOf(false)
    private var prefetchJob: Job? = null
    private var planJob: Job? = null
    private var pendingStart: PreviewRoute? = null
    private var pendingPlan: GeoPoint? = null
    private var notificationAsked = false

    private val locationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
            if (result[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
                result[Manifest.permission.ACCESS_COARSE_LOCATION] == true
            ) {
                pendingPlan?.let { target ->
                    pendingPlan = null
                    planTo(target)
                }
                pendingStart?.let { start ->
                    pendingStart = null
                    proceedStart(start)
                }
            } else {
                pendingPlan = null
                pendingStart = null
                notice = "位置情報が許可されていないため、経路の計算と案内ができません"
            }
        }

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val start = pendingStart
            pendingStart = null
            if (start != null) launchNavigation(start)
            if (!granted) {
                notice = "通知が許可されていないため、画面オフ中の案内通知は表示されません"
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        MapLibre.getInstance(this)
        HttpRequestUtil.setOkHttpClient(http)
        onNewIntent(intent)
        updateBatteryState()
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    NavShell()
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        updateBatteryState()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val uri = intent.dataString
            ?: intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()?.takeIf { it.isNotEmpty() }
            ?: return
        val sharedRoute = runCatching { RouteLink.decodeUri(uri) }.getOrNull()
        if (sharedRoute != null) {
            // §4.1: the waypoint list is authoritative. Never call the router
            // here; measure the line and go straight to the preview.
            planJob?.cancel()
            planning = false
            stopRunningNavigation()
            showExternalPreview(sharedRoute)
            return
        }
        if (uri.startsWith("geo:", ignoreCase = true) || uri.contains("google.", ignoreCase = true)) {
            val target = DestinationLink.decode(uri)
            if (target == null) {
                if (!NavSession.state.value.active) NavSession.reset()
                notice = "共有された地点を読み取れませんでした"
            } else {
                planJob?.cancel()
                planning = false
                stopRunningNavigation()
                if (!NavSession.state.value.active) NavSession.reset()
                preview = null
                destination = target
                notice = null
            }
        } else if (uri.contains("route=") || uri.contains("points=")) {
            if (!NavSession.state.value.active) NavSession.reset()
            notice = "共有リンクを読み込めませんでした"
        }
    }

    private fun showExternalPreview(points: List<GeoPoint>) {
        if (!NavSession.state.value.active) NavSession.reset()
        val distance = pathDistanceMeters(points)
        val route = NavRoute(
            points = points,
            distanceMeters = distance,
            timeSeconds = estimatedBikeSeconds(distance),
            instructions = WaypointGuidance.instructions(points),
            appliedReportIds = emptyList(),
        )
        preview = PreviewRoute(route, RouteSource.WEB, points)
        destination = null
        notice = null
        prefetchMapTiles(points)
    }

    // ---- destination planning ---------------------------------------------

    private fun selectDestination(point: GeoPoint) {
        if (NavSession.state.value.active) return
        NavSession.reset()
        destination = point
        preview = null
        notice = null
    }

    private fun requestPlan() {
        val target = destination ?: return
        if (!hasLocationPermission()) {
            pendingPlan = target
            locationPermissionLauncher.launch(
                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
            )
            return
        }
        planTo(target)
    }

    private fun planTo(target: GeoPoint) {
        if (planning) return
        planning = true
        notice = null
        planJob?.cancel()
        planJob = lifecycleScope.launch {
            val from = currentLocation()
            if (from == null) {
                planning = false
                notice = "現在地を取得できませんでした。地図の現在地表示を待ってから「ここへ」を押してください"
                return@launch
            }
            if (destination != target) {
                planning = false
                return@launch
            }
            val result = routeClient.fetchRoute(from = from, to = target)
            planning = false
            result.onSuccess { route ->
                preview = PreviewRoute(route, RouteSource.APP, listOf(from, target))
                destination = null
                notice = null
                prefetchMapTiles(route.points)
            }.onFailure { error ->
                notice = error.message ?: "経路を取得できませんでした"
            }
        }
    }

    private suspend fun currentLocation(): GeoPoint? = withContext(Dispatchers.IO) {
        val last = runCatching { Tasks.await(fused.lastLocation, 3, TimeUnit.SECONDS) }.getOrNull()
            ?.takeIf { System.currentTimeMillis() - it.time < 2 * 60 * 1000L }
        val fine = ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
        val priority = if (fine) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY
        val location = last ?: runCatching {
            Tasks.await(fused.getCurrentLocation(priority, null), 12, TimeUnit.SECONDS)
        }.getOrNull()
        location?.let { GeoPoint(it.latitude, it.longitude) }
    }

    // ---- navigation lifecycle ---------------------------------------------

    private fun requestStart(start: PreviewRoute) {
        if (!hasLocationPermission()) {
            pendingStart = start
            locationPermissionLauncher.launch(
                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
            )
            return
        }
        proceedStart(start)
    }

    private fun proceedStart(start: PreviewRoute) {
        val notificationsDenied = Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        if (notificationsDenied && !notificationAsked) {
            notificationAsked = true
            pendingStart = start
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            return
        }
        launchNavigation(start)
        if (notificationsDenied) {
            notice = "通知が許可されていないため、画面オフ中の案内通知は表示されません"
        }
    }

    private fun launchNavigation(start: PreviewRoute) {
        NavSession.offer(LaunchRequest(start.route, start.source, start.waypoints))
        ContextCompat.startForegroundService(this, Intent(this, NavService::class.java))
        overview = false
        preview = null
        destination = null
        notice = null
    }

    private fun stopRunningNavigation() {
        if (!NavSession.state.value.active) return
        startService(Intent(this, NavService::class.java).setAction(NavService.ACTION_STOP))
    }

    private fun pauseNavigation(paused: Boolean) {
        val action = if (paused) NavService.ACTION_PAUSE else NavService.ACTION_RESUME
        startService(Intent(this, NavService::class.java).setAction(action))
    }

    private fun dismissArrival() {
        NavSession.reset()
        overview = false
        preview = null
        destination = null
        notice = null
    }

    // ---- map / permissions / battery --------------------------------------

    private fun prefetchMapTiles(points: List<GeoPoint>) {
        if (points.size < 2) return
        val currentStyle = styleUrl
        prefetchJob?.cancel()
        prefetchJob = lifecycleScope.launch {
            val template = OpenFreeMapTiles(http).tileTemplate(currentStyle) ?: return@launch
            TilePrefetcher(http, template).prefetch(points)
        }
    }

    private fun hasLocationPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun updateBatteryState() {
        val power = getSystemService(POWER_SERVICE) as PowerManager
        batteryOptimized = !power.isIgnoringBatteryOptimizations(packageName)
    }

    private fun openBatterySettings() {
        runCatching { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
            .onFailure { startActivity(Intent(Settings.ACTION_SETTINGS)) }
    }

    // ---- Compose -----------------------------------------------------------

    @Composable
    private fun NavShell() {
        val navState by NavSession.state.collectAsStateWithLifecycle()
        DisposableEffect(navState.active) {
            // §7.2: keep the screen on only while the rider is actually
            // navigating; a screen the rider turned off stays off.
            if (navState.active) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
            onDispose { window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
        }
        LaunchedEffect(Unit) {
            RemoteMapConfig(BuildConfig.API_ENDPOINT, http).styleUrl()?.let { remote ->
                if (remote != styleUrl) styleUrl = remote
            }
        }
        val visibleRoute = when {
            navState.route != null && (navState.active || navState.phase == NavPhaseUi.ARRIVED) -> navState.route!!.points
            preview != null -> preview!!.route.points
            else -> emptyList()
        }
        val current = if (navState.active) navState.current else null

        Box(modifier = Modifier.fillMaxSize()) {
            if (!(navState.paused && navState.active)) {
                CycloadMap(
                    styleUrl = styleUrl,
                    route = visibleRoute,
                    current = current,
                    bearing = if (navState.active) navState.bearing else null,
                    destination = destination,
                    follow = navState.active && !overview && !navState.paused,
                    onLongPress = ::selectDestination,
                    onMapClick = { if (navState.active) overview = !overview },
                    modifier = Modifier.fillMaxSize(),
                )
            }
            when {
                navState.phase == NavPhaseUi.ARRIVED -> ArrivalCard()
                navState.active -> NavigatingCard(navState)
                preview != null -> PreviewCard(preview!!)
                else -> MapCard(navState)
            }
        }
    }

    @Composable
    private fun BoxScope.Panel(content: @Composable () -> Unit) {
        Surface(
            modifier = Modifier
                .align(Alignment.TopStart)
                .padding(16.dp)
                .fillMaxWidth(0.92f),
            color = Color.White.copy(alpha = 0.96f),
            shape = RoundedCornerShape(18.dp),
            tonalElevation = 2.dp,
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                content()
            }
        }
    }

    @Composable
    private fun BoxScope.MapCard(navState: NavUiState) {
        Panel {
            Text("Cycload ナビ", style = MaterialTheme.typography.titleLarge)
            val banner = navState.banner
            Text(notice ?: banner ?: "地図を長押しして目的地を選び、「ここへ」を押してください。")
            if (planning) {
                CircularProgressIndicator()
                Text("経路を計算しています…")
            }
            if (batteryOptimized) {
                Text("画面オフの案内が途切れないよう、電池最適化から除外してください。")
                OutlinedButton(
                    onClick = ::openBatterySettings,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text("電池の設定を開く")
                }
            }
            val target = destination
            if (target != null) {
                Text("目的地: ${"%.4f".format(target.latitude)}, ${"%.4f".format(target.longitude)}")
                Button(
                    onClick = ::requestPlan,
                    enabled = !planning,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text("ここへ")
                }
                OutlinedButton(
                    onClick = { destination = null },
                    enabled = !planning,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text("取り消す")
                }
            }
        }
    }

    @Composable
    private fun BoxScope.PreviewCard(value: PreviewRoute) {
        Panel {
            Text("走行前の確認", style = MaterialTheme.typography.titleLarge)
            Text("距離 ${formatDistance(value.route.distanceMeters)}")
            Text("目安 ${formatEstimate(estimatedBikeSeconds(value.route.distanceMeters))}（15km/h・到着を保証するものではありません）")
            Text("経路の出所: ${value.source.label}")
            notice?.let { Text(it) }
            if (batteryOptimized) {
                Text("画面オフの案内が途切れないよう、電池最適化から除外してください。")
                OutlinedButton(
                    onClick = ::openBatterySettings,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text("電池の設定を開く")
                }
            }
            Button(
                onClick = { requestStart(value) },
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text("走行開始")
            }
            OutlinedButton(
                onClick = { preview = null },
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text("地図に戻る")
            }
        }
    }

    @Composable
    private fun BoxScope.NavigatingCard(navState: NavUiState) {
        Panel {
            Text(
                when (navState.phase) {
                    NavPhaseUi.REROUTING -> "新しいルートを計算しています"
                    else -> navState.nextText ?: "案内を準備しています"
                },
                style = MaterialTheme.typography.headlineSmall,
            )
            Text("残り ${formatDistance(navState.remainingMeters)}")
            navState.banner?.let { banner ->
                Text(banner, color = Color(0xFFB42318))
            }
            if (navState.paused) {
                Text("一時停止中（位置取得は10秒間隔）")
            } else {
                Text(if (overview) "全体表示中（地図をタップで追従）" else "地図をタップで全体表示")
            }
            notice?.let { Text(it) }
            if (!navState.voiceAvailable) {
                Text("この端末では日本語音声が使えないため、ビープと振動で案内します")
            }
            Button(
                onClick = { pauseNavigation(!navState.paused) },
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(if (navState.paused) "再開" else "一時停止")
            }
            OutlinedButton(
                onClick = {
                    notice = null
                    overview = false
                    startService(Intent(this@MainActivity, NavService::class.java).setAction(NavService.ACTION_STOP))
                },
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text("中止")
            }
        }
    }

    @Composable
    private fun BoxScope.ArrivalCard() {
        Panel {
            Text("目的地に到着しました", style = MaterialTheme.typography.headlineSmall)
            Text("位置情報の取得と案内を終了しました。")
            Button(
                onClick = ::dismissArrival,
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text("地図に戻る")
            }
        }
    }
}
