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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.Tasks
import jp.cycload.navcore.BLOCKING_DIFFICULTY
import jp.cycload.navcore.DestinationLink
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.MapConfig
import jp.cycload.navcore.NavRoute
import jp.cycload.navcore.PersonalAvoid
import jp.cycload.navcore.RoadReport
import jp.cycload.navcore.RouteLink
import jp.cycload.navcore.WaypointGuidance
import jp.cycload.navcore.decimateForPersonalAvoid
import jp.cycload.navcore.estimatedBikeSeconds
import jp.cycload.navcore.formatDistance
import jp.cycload.navcore.formatEstimate
import jp.cycload.navcore.pathDistanceMeters
import jp.cycload.navcore.routeReportSummary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.maplibre.android.MapLibre
import org.maplibre.android.module.http.HttpRequestUtil
import java.util.concurrent.TimeUnit

/** The report overlay waits this long after the camera settles (§5.5). */
private const val REPORT_DEBOUNCE_MS = 350L

/**
 * Phase 3/4 app shell (design spec §4.1, §8, §12). Two entry points converge
 * on one preview: a long-press destination calls POST /api/nav/route, while a
 * shared `?route=` / `cycload://route?points=` link is authoritative and is
 * measured, never recalculated. Navigation itself is owned by NavService; this
 * activity only sends intents and reads NavSession.state (§6.5).
 */
class MainActivity : ComponentActivity() {
    private val http by lazy { CycloadHttp.create(this) }
    private val avoidStore by lazy { PersonalAvoidStore(this) }
    private val routeClient by lazy {
        RouteClient(BuildConfig.API_ENDPOINT, personalAvoidStore = avoidStore, resources = resources, client = http)
    }
    private val reportClient by lazy { ReportClient(BuildConfig.API_ENDPOINT, resources = resources, client = http) }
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
    // The overlay the map has loaded: display only (design spec §4). Nothing
    // here is sent back to the router, so a stale page can only mis-colour the
    // map — the penalties are assembled server-side from D1.
    private var reports by mutableStateOf<List<RoadReport>>(emptyList())
    private var selectedReport by mutableStateOf<RoadReport?>(null)
    private var viewport by mutableStateOf<MapBounds?>(null)
    private var reportJob: Job? = null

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
                notice = getString(R.string.notice_location_permission)
            }
        }

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val start = pendingStart
            pendingStart = null
            if (start != null) launchNavigation(start)
            if (!granted) {
                notice = getString(R.string.notice_notifications_denied)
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
                notice = getString(R.string.notice_shared_place_unreadable)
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
            notice = getString(R.string.notice_shared_link_unreadable)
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
                notice = getString(R.string.notice_current_location_unavailable)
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
                notice = error.message ?: getString(R.string.route_fetch_failed)
            }
        }
    }

    /**
     * One `GET /api/reports` per settled camera. A momentum pan ends in several
     * idle events within a few hundred ms, and each would otherwise be its own
     * request against the Worker's per-IP budget; the same 350ms the design
     * spec gives the overlay (§5.5) keeps one pan to one request.
     */
    private fun loadReports(bounds: MapBounds) {
        if (bounds.key() == viewport?.key()) return
        viewport = bounds
        reportJob?.cancel()
        reportJob = lifecycleScope.launch {
            delay(REPORT_DEBOUNCE_MS)
            reportClient.fetch(bounds).onSuccess { page -> reports = page.reports }
            // A failed fetch leaves the previous overlay in place: the map stays
            // usable and there is nothing for the rider to fix.
        }
    }

    /** この道を避ける / 通行止めにする: the rider's own list, on this device only. */
    private fun avoidReport(report: RoadReport, block: Boolean) {
        val stored = avoidStore.add(PersonalAvoid(decimateForPersonalAvoid(report.points), block))
        selectedReport = null
        notice = getString(if (stored) R.string.notice_avoid_added else R.string.notice_avoid_not_added)
        // The answer depends on the list, so an added section re-asks for the
        // same line instead of leaving a preview that silently ignores it.
        if (stored) preview?.let(::replanPreview)
    }

    private fun replanPreview(value: PreviewRoute) {
        if (planning || value.waypoints.size < 2) return
        planning = true
        planJob?.cancel()
        planJob = lifecycleScope.launch {
            val result = routeClient.fetchRoute(value.waypoints)
            planning = false
            result.onSuccess { route ->
                preview = PreviewRoute(route, value.source, value.waypoints)
                prefetchMapTiles(route.points)
            }.onFailure { error ->
                notice = error.message ?: getString(R.string.route_fetch_failed)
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
            notice = getString(R.string.notice_notifications_denied)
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
                    reports = reports,
                    selectedReportId = selectedReport?.id,
                    current = current,
                    bearing = if (navState.active) navState.bearing else null,
                    destination = destination,
                    follow = navState.active && !overview && !navState.paused,
                    onLongPress = ::selectDestination,
                    onMapClick = { if (navState.active) overview = !overview },
                    onReportTap = { report -> selectedReport = report },
                    onViewportChange = ::loadReports,
                    modifier = Modifier.fillMaxSize(),
                )
            }
            val tapped = selectedReport
            when {
                navState.phase == NavPhaseUi.ARRIVED -> ArrivalCard()
                navState.active -> NavigatingCard(navState)
                // A tapped report wins over the preview: the rider asked about
                // this line, and closing the card brings the preview back.
                tapped != null -> ReportCard(tapped)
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
            Text(stringResource(R.string.map_title), style = MaterialTheme.typography.titleLarge)
            val banner = navState.banner
            Text(notice ?: banner ?: stringResource(R.string.map_hint))
            if (planning) {
                CircularProgressIndicator()
                Text(stringResource(R.string.map_planning))
            }
            if (batteryOptimized) {
                Text(stringResource(R.string.map_battery_hint))
                OutlinedButton(
                    onClick = ::openBatterySettings,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(stringResource(R.string.map_open_battery))
                }
            }
            val target = destination
            if (target != null) {
                Text(stringResource(R.string.map_destination, "%.4f".format(target.latitude), "%.4f".format(target.longitude)))
                Button(
                    onClick = ::requestPlan,
                    enabled = !planning,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(stringResource(R.string.map_go_here))
                }
                OutlinedButton(
                    onClick = { destination = null },
                    enabled = !planning,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(stringResource(R.string.map_cancel))
                }
            }
        }
    }

    @Composable
    private fun BoxScope.PreviewCard(value: PreviewRoute) {
        Panel {
            Text(stringResource(R.string.preview_title), style = MaterialTheme.typography.titleLarge)
            Text(stringResource(R.string.preview_distance, formatDistance(value.route.distanceMeters)))
            Text(stringResource(R.string.preview_estimate, formatEstimate(estimatedBikeSeconds(value.route.distanceMeters))))
            Text(stringResource(R.string.preview_source, stringResource(value.source.labelRes)))
            // §5.5: 考慮した報告 is the Worker's own count (`applied_report_ids`);
            // 経路上に残った報告 is computed here from the reports the map has
            // loaded, so it never claims 避けた — the router may put the line
            // back on the same street.
            Text(stringResource(R.string.preview_reports_applied, value.route.appliedReportIds.size))
            val summary = routeReportSummary(value.route.points, reports)
            Text(
                if (summary.total == 0) stringResource(R.string.preview_reports_none)
                else stringResource(R.string.preview_reports_remaining, summary.total),
                color = if (summary.blocking > 0) Color(0xFFB42318) else Color.Unspecified,
            )
            if (summary.blocking > 0) Text(stringResource(R.string.preview_reports_blocking, summary.blocking))
            notice?.let { Text(it) }
            if (batteryOptimized) {
                Text(stringResource(R.string.map_battery_hint))
                OutlinedButton(
                    onClick = ::openBatterySettings,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(stringResource(R.string.map_open_battery))
                }
            }
            Button(
                onClick = { requestStart(value) },
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(stringResource(R.string.start_navigation))
            }
            OutlinedButton(
                onClick = { preview = null },
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(stringResource(R.string.back_to_map))
            }
        }
    }

    @Composable
    private fun BoxScope.NavigatingCard(navState: NavUiState) {
        Panel {
            Text(
                when (navState.phase) {
                    NavPhaseUi.REROUTING -> stringResource(R.string.nav_rerouting)
                    else -> navState.nextText ?: stringResource(R.string.nav_preparing)
                },
                style = MaterialTheme.typography.headlineSmall,
            )
            Text(stringResource(R.string.nav_remaining, formatDistance(navState.remainingMeters)))
            navState.banner?.let { banner ->
                Text(banner, color = Color(0xFFB42318))
            }
            if (navState.paused) {
                Text(stringResource(R.string.nav_paused))
            } else {
                Text(if (overview) stringResource(R.string.nav_overview) else stringResource(R.string.nav_follow_hint))
            }
            notice?.let { Text(it) }
            if (!navState.voiceAvailable) {
                Text(stringResource(R.string.nav_voice_unavailable))
            }
            Button(
                onClick = { pauseNavigation(!navState.paused) },
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(if (navState.paused) stringResource(R.string.nav_resume) else stringResource(R.string.nav_pause))
            }
            OutlinedButton(
                onClick = {
                    notice = null
                    overview = false
                    startService(Intent(this@MainActivity, NavService::class.java).setAction(NavService.ACTION_STOP))
                },
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(stringResource(R.string.nav_stop))
            }
        }
    }

    @Composable
    private fun BoxScope.ReportCard(report: RoadReport) {
        Panel {
            Text(
                report.title ?: difficultyLabel(report.difficulty),
                style = MaterialTheme.typography.titleMedium,
            )
            Text(stringResource(R.string.report_difficulty, difficultyLabel(report.difficulty), report.confirmationCount))
            report.category?.let { category -> Text(category) }
            report.description?.let { description -> Text(description) }
            Text(stringResource(R.string.report_overlay_note))
            Button(
                onClick = { avoidReport(report, block = false) },
                enabled = report.points.size >= 2,
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(stringResource(R.string.report_avoid))
            }
            if (report.difficulty >= BLOCKING_DIFFICULTY) {
                Button(
                    onClick = { avoidReport(report, block = true) },
                    enabled = report.points.size >= 2,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(stringResource(R.string.report_block))
                }
            }
            OutlinedButton(
                onClick = { selectedReport = null },
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(stringResource(R.string.report_close))
            }
        }
    }

    /** The five difficulty names are the web app's (`src/lib/difficulty.js`). */
    @Composable
    private fun difficultyLabel(value: Int): String = stringResource(
        when (value.coerceIn(0, 4)) {
            0 -> R.string.difficulty_0
            1 -> R.string.difficulty_1
            2 -> R.string.difficulty_2
            3 -> R.string.difficulty_3
            else -> R.string.difficulty_4
        },
    )

    @Composable
    private fun BoxScope.ArrivalCard() {
        Panel {
            Text(stringResource(R.string.arrival_title), style = MaterialTheme.typography.headlineSmall)
            Text(stringResource(R.string.arrival_body))
            Button(
                onClick = ::dismissArrival,
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(stringResource(R.string.back_to_map))
            }
        }
    }
}
