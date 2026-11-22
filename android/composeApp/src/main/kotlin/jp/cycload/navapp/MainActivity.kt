package jp.cycload.navapp

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import jp.cycload.navcore.DestinationLink
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.NavRoute
import jp.cycload.navcore.PersonalAvoid
import jp.cycload.navcore.PersonalAvoidLimits
import jp.cycload.navcore.RoadReport
import jp.cycload.navcore.RouteLink
import jp.cycload.navcore.RouteReportSummary
import jp.cycload.navcore.decimateForPersonalAvoid
import jp.cycload.navcore.reportsOnRoute
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.maplibre.android.MapLibre
import org.maplibre.android.maps.MapView

/**
 * Phase 3 (design spec §12): the map and the route preview.
 *
 * The activity owns three things — the MapLibre view, the route being previewed
 * and the permission/announcement plumbing. Everything about *what* the rider
 * should do comes from nav-core, and everything about *where the rider is during
 * a ride* comes from NavService through `NavSession`; the activity deliberately
 * keeps no authoritative position of its own (§6.5).
 */
class MainActivity : ComponentActivity() {
    private lateinit var mapView: MapView
    private val mapController = MapController()
    private lateinit var routeClient: RouteClient
    private lateinit var reportClient: ReportClient
    private lateinit var avoidStore: PersonalAvoidStore
    private lateinit var store: RouteStore
    private lateinit var here: HereTracker

    private var waypoints by mutableStateOf<List<GeoPoint>>(emptyList())
    private var route by mutableStateOf<NavRoute?>(null)
    private var routeJson by mutableStateOf<String?>(null)
    private var destination by mutableStateOf<GeoPoint?>(null)
    private var candidate by mutableStateOf<GeoPoint?>(null)
    private var message by mutableStateOf<String?>(null)
    private var busy by mutableStateOf(false)
    private var hereFix by mutableStateOf<GeoPoint?>(null)
    private var reports by mutableStateOf<List<RoadReport>>(emptyList())
    private var selectedReport by mutableStateOf<RoadReport?>(null)
    private var routeSummary by mutableStateOf<RouteReportSummary?>(null)
    private var avoidSections by mutableStateOf<List<PersonalAvoid>>(emptyList())
    private var showAvoidList by mutableStateOf(false)
    private var reportFetch: Job? = null
    private var lastBoundsKey: String? = null

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { granted ->
        if (granted.values.any { it }) {
            here.start()
        } else {
            message = "現在地を取得できません。地図を長押しして目的地を選んでください。"
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // MapLibre needs one process-wide instance before any MapView is created.
        MapLibre.getInstance(this)
        avoidStore = PersonalAvoidStore(this)
        avoidSections = avoidStore.sections()
        routeClient = RouteClient(AppConfig.apiEndpoint, avoidStore)
        reportClient = ReportClient(AppConfig.apiEndpoint)
        store = RouteStore(this)
        here = HereTracker(this) { location -> onHereFix(location) }
        mapView = MapView(this).apply { onCreate(savedInstanceState) }
        mapController.onLongPress = { point -> onLongPress(point) }
        mapController.onReportTap = { id ->
            // A tap on empty map closes the card; a tap on a report opens it.
            selectedReport = id?.let { reportId -> reports.firstOrNull { it.id == reportId } }
        }
        mapController.onCameraIdle = { scheduleReportFetch() }
        mapController.attach(mapView) {
            hereFix?.let { mapController.centerOn(it) }
            // The camera may already have gone idle before the style existed, so
            // the first report fetch is asked for explicitly rather than waiting
            // for a gesture that may never come.
            scheduleReportFetch()
        }

        setContent {
            CycloadTheme {
                val navState by NavSession.state.collectAsStateWithLifecycle()
                val navPosition by NavSession.position.collectAsStateWithLifecycle()
                val voiceAvailable by NavSession.voiceAvailable.collectAsStateWithLifecycle()

                // One puck, one owner: while a ride runs the service's fixes are
                // the truth, and the activity's own 3s stream is switched off.
                LaunchedEffect(navState.isActive) {
                    if (navState.isActive) here.stop() else here.start()
                }
                LaunchedEffect(navState.isActive, navPosition, hereFix) {
                    val point = if (navState.isActive) navPosition else hereFix
                    mapController.setHere(point, follow = navState.isActive)
                }
                LaunchedEffect(route) {
                    mapController.setRoute(route?.points ?: emptyList(), fitCamera = route != null)
                }
                LaunchedEffect(destination) { mapController.setDestination(destination) }
                LaunchedEffect(candidate) { mapController.setCandidate(candidate) }
                LaunchedEffect(reports) { mapController.setReports(reports) }
                LaunchedEffect(selectedReport) { mapController.setSelectedReport(selectedReport) }
                // The corridor test is O(reports x route points): on a 200-report
                // viewport that is a visible pause on the main thread, so it runs
                // off it and only the answer comes back.
                LaunchedEffect(route, reports) {
                    val current = route
                    val loaded = reports
                    if (current == null) {
                        routeSummary = null
                    } else {
                        routeSummary = withContext(Dispatchers.Default) {
                            val onRoute = reportsOnRoute(current.points, loaded)
                            val counts = onRoute.groupingBy { it.difficulty }.eachCount()
                            RouteReportSummary(
                                total = onRoute.size,
                                blocking = onRoute.count { it.difficulty >= 3 },
                                counts = counts.entries.sortedByDescending { it.key }
                                    .map { jp.cycload.navcore.difficultyInfo(it.key) to it.value },
                            )
                        }
                    }
                }
                // §7.2: keep the screen awake only while a ride is actually
                // running and the app is in front; the screen-off case must not
                // hold a wakelock.
                LaunchedEffect(navState.isActive) {
                    if (navState.isActive) {
                        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    } else {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    }
                }

                MapScreen(
                    mapView = mapView,
                    candidate = candidate,
                    destination = destination,
                    route = route,
                    navState = navState,
                    message = message,
                    busy = busy,
                    voiceAvailable = voiceAvailable,
                    onConfirmDestination = { confirmDestination() },
                    onCancelDestination = {
                        candidate = null
                        route = null
                        waypoints = emptyList()
                        message = null
                        NavSession.setState(NavUiState.Idle)
                    },
                    onStartNavigation = { startNavigation() },
                    onStopNavigation = { NavService.stop(this@MainActivity) },
                    onShowWholeRoute = { mapController.fit(route?.points ?: waypoints) },
                    onDismissArrival = {
                        NavSession.reset()
                        route = null
                        destination = null
                        waypoints = emptyList()
                    },
                    onOpenSettings = { openTextToSpeechSettings() },
                    selectedReport = selectedReport,
                    routeSummary = routeSummary,
                    avoidSections = avoidSections,
                    showAvoidList = showAvoidList,
                    onSelectReport = { id ->
                        selectedReport = id?.let { reportId -> reports.firstOrNull { it.id == reportId } }
                    },
                    onAvoidReport = { report, block -> addPersonalAvoid(report, block) },
                    onShowAvoidList = { visible -> showAvoidList = visible },
                    onRemoveAvoid = { section -> removePersonalAvoid(section) },
                )
            }
        }

        ensurePermissions()
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    /**
     * Two entry points share this screen (integration spec of 2026-11-08):
     * `cycload://route?points=…` / `?route=…` carries the whole waypoint list,
     * while `geo:` and Google Maps links carry one destination. A route link is
     * tried first because its payload cannot be mistaken for a destination.
     */
    private fun handleIntent(intent: Intent?) {
        val uri = intent?.dataString?.takeIf { it.isNotBlank() } ?: return
        if (uri.contains("points=") || uri.contains("route=")) {
            try {
                val points = RouteLink.decodeUri(uri)
                waypoints = points
                candidate = null
                fetchRoute(points)
            } catch (error: RouteLink.RouteLinkException) {
                // A refused link explains itself instead of landing on a plain
                // map that looks like it carried nothing (same rule as the web).
                message = error.message ?: "共有リンクを読み込めませんでした"
            }
            return
        }
        val place = DestinationLink.parse(uri)
        if (place != null) {
            route = null
            destination = null
            waypoints = emptyList()
            candidate = place.point
            message = if (place.label != null) "共有された地点：${place.label}" else null
            return
        }
        message = "共有されたリンクから地点を読み取れませんでした"
    }

    private fun onLongPress(point: GeoPoint) {
        // A ride in progress owns the screen: a long press must not quietly
        // replace its state with a preview.
        if (NavSession.state.value.isActive) return
        // A long press starts a new destination: keeping the previous line on
        // screen would make it look like the tapped point extends it.
        route = null
        destination = null
        waypoints = emptyList()
        message = null
        candidate = point
        NavSession.setState(NavUiState.Idle)
    }

    private fun onHereFix(location: Location) {
        val point = GeoPoint(location.latitude, location.longitude)
        if (hereFix == null) mapController.centerOn(point)
        hereFix = point
    }

    private fun confirmDestination() {
        val target = candidate ?: return
        val from = hereFix
        if (from == null) {
            // The route request needs a real origin; the Worker takes `from`.
            message = "現在地を取得しています。数秒待ってからもう一度お試しください。"
            return
        }
        fetchRoute(listOf(from, target))
    }

    private fun fetchRoute(points: List<GeoPoint>) {
        if (!AppConfig.hasApiEndpoint) {
            message = "経路サーバーが設定されていません（cycloadApiEndpoint）"
            return
        }
        busy = true
        message = null
        lifecycleScope.launch {
            val result = routeClient.fetchRoute(points)
            busy = false
            result
                .onSuccess { response ->
                    waypoints = points
                    route = response.route
                    routeJson = response.json
                    destination = points.last()
                    candidate = null
                    // §6.5 counts Preview among the session's states; nothing is
                    // on disk yet, because a preview is not a ride that could
                    // resume after the process dies.
                    NavSession.setState(NavUiState.Preview)
                    mapController.setRoute(response.route.points, fitCamera = true)
                }
                .onFailure { error ->
                    message = error.message ?: "経路を取得できませんでした"
                }
        }
    }

    /**
     * Reports are re-fetched on camera idle, debounced: a scroll-wheel zoom or a
     * momentum drag ends `moveend` several times in quick succession, and every
     * one of those would otherwise be its own request (the same 250ms rule the
     * web map learned from measuring the pan cost).
     */
    private fun scheduleReportFetch() {
        reportFetch?.cancel()
        reportFetch = lifecycleScope.launch {
            delay(REPORT_FETCH_DEBOUNCE_MILLIS)
            val bounds = mapController.visibleBounds() ?: return@launch
            val key = bounds.key()
            if (key == lastBoundsKey && reports.isNotEmpty()) return@launch
            lastBoundsKey = key
            reportClient.fetch(bounds)
                .onSuccess { page ->
                    reports = page.reports
                    // A refresh that dropped the selected report closes the card
                    // instead of leaving it describing something not on screen.
                    selectedReport = selectedReport?.let { selected ->
                        page.reports.firstOrNull { it.id == selected.id }
                    }
                }
                .onFailure { error ->
                    // The overlay is a nicety: a failed fetch must not replace a
                    // routing message the rider is reading.
                    if (reports.isEmpty()) message = error.message
                }
        }
    }

    private fun addPersonalAvoid(report: RoadReport, block: Boolean) {
        if (report.points.size < 2) return
        val section = PersonalAvoid(decimateForPersonalAvoid(report.points), block)
        if (!avoidStore.add(section)) {
            message = if (avoidStore.sections().size >= PersonalAvoidLimits.MAX_SECTIONS) {
                "回避リストは${PersonalAvoidLimits.MAX_SECTIONS}件までです"
            } else {
                "この区間はすでに回避リストにあります"
            }
            return
        }
        avoidSections = avoidStore.sections()
        selectedReport = null
        message = if (block) "この区間を通行止めとして登録しました" else "この区間を避けるように登録しました"
        // The list rides inside the route request, so a change invalidates the
        // line the rider is looking at.
        if (route != null && waypoints.size >= 2) fetchRoute(waypoints)
    }

    private fun removePersonalAvoid(section: PersonalAvoid) {
        avoidStore.remove(section)
        avoidSections = avoidStore.sections()
        message = "回避リストから解除しました"
        if (avoidSections.isEmpty()) showAvoidList = false
        if (route != null && waypoints.size >= 2) fetchRoute(waypoints)
    }

    private fun startNavigation() {
        val json = routeJson ?: return
        // Written before the service starts, because the service reads the ride
        // from disk: that is what makes a START_STICKY restart resume the line
        // instead of going quiet.
        store.save(waypoints, json)
        NavService.start(this)
    }

    private fun ensurePermissions() {
        val missing = ArrayList<String>()
        if (!hasLocationPermission()) {
            missing.add(Manifest.permission.ACCESS_FINE_LOCATION)
            missing.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            missing.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (missing.isNotEmpty()) permissionLauncher.launch(missing.toTypedArray())
    }

    private fun hasLocationPermission(): Boolean = here.hasLocationPermission()

    private fun openTextToSpeechSettings() {
        val intent = Intent("com.android.settings.TTS_SETTINGS")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { startActivity(intent) }.onFailure {
            runCatching { startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }

    // MapView has its own lifecycle; Compose's AndroidView only attaches the
    // view, so these must be forwarded by hand or the map stops rendering when
    // the activity is backgrounded.
    override fun onStart() {
        super.onStart()
        mapView.onStart()
        if (!NavSession.state.value.isActive) here.start()
    }

    override fun onResume() {
        super.onResume()
        mapView.onResume()
    }

    override fun onPause() {
        mapView.onPause()
        super.onPause()
    }

    override fun onStop() {
        mapView.onStop()
        here.stop()
        super.onStop()
    }

    override fun onLowMemory() {
        super.onLowMemory()
        mapView.onLowMemory()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        mapView.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        mapView.onDestroy()
        super.onDestroy()
    }

    private companion object {
        const val REPORT_FETCH_DEBOUNCE_MILLIS = 350L
    }
}
