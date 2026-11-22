package jp.cycload.navapp

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import jp.cycload.navcore.CadenceTracker
import jp.cycload.navcore.Fix
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.LocationPolicy
import jp.cycload.navcore.NavConfig
import jp.cycload.navcore.NavCore
import jp.cycload.navcore.NavEvent
import jp.cycload.navcore.NavNotice
import jp.cycload.navcore.NavPhase
import jp.cycload.navcore.navNotice
import jp.cycload.navcore.pausedLocationPolicy
import jp.cycload.navcore.shouldRefreshNotice
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Phase 4 (design spec §6, §7): the single owner of a ride.
 *
 * The service feeds FusedLocation fixes into NavCore and plays back what comes
 * out — voice lines, the notification, reroute requests, arrival — while the UI
 * only observes `NavSession`. It keeps working with the screen off (that is the
 * whole point of the foreground service) and never draws: the map is the
 * activity's business, so a dark screen costs no render work.
 *
 * Verified by the JVM tests only at the nav-core boundary; the parts that need a
 * device — real GPS, a Japanese TTS voice, an OEM's background restrictions —
 * have not been measured yet (design spec §12 Phase 6).
 */
class NavService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val cadence = CadenceTracker(NavConfig())

    private lateinit var store: RouteStore
    private lateinit var voice: NavVoice
    private lateinit var routeClient: RouteClient
    private lateinit var locationClient: FusedLocationProviderClient

    private var core: NavCore? = null
    private var session: StoredRoute? = null
    private var appliedPolicy: LocationPolicy? = null
    private var lastNoticeAtMillis = 0L
    private var rerouting = false
    private var rerouteJob: Job? = null
    private var finished = false
    private var foreground = false
    private var paused = false

    private val locationCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            result.lastLocation?.let { location -> onFix(location) }
        }
    }

    override fun onCreate() {
        super.onCreate()
        store = RouteStore(this)
        // The rider's own avoid list rides along on every route request, reroutes included.
        routeClient = RouteClient(AppConfig.apiEndpoint, PersonalAvoidStore(this))
        locationClient = LocationServices.getFusedLocationProviderClient(this)
        voice = NavVoice(this)
        voice.start()
        createChannel()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopNavigation()
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_PAUSE) {
            // A pause with no ride to pause is a stale button press (the activity
            // recreated before the service did): leave nothing running.
            if (core == null) {
                stopSelf()
                return START_NOT_STICKY
            }
            // §6.4: guidance continues at a 10s cadence; only the radio budget
            // and the map's following change.
            paused = true
            NavSession.setPaused(true)
            requestLocation(pausedLocationPolicy())
            core?.let { publish(state = stateFor(it), force = true) }
            return START_STICKY
        }
        if (intent?.action == ACTION_RESUME) {
            if (core == null) {
                stopSelf()
                return START_NOT_STICKY
            }
            paused = false
            NavSession.setPaused(false)
            cadence.reset()
            requestLocation(cadence.policy)
            core?.let { publish(state = stateFor(it), force = true) }
            return START_STICKY
        }
        startAsForeground()

        // A START_STICKY restart arrives with a null intent, so the route is
        // reloaded from the store rather than from extras: the ride must survive
        // the process being killed mid-way.
        val stored = store.load()
        if (stored == null) {
            stopAsDone()
            return START_NOT_STICKY
        }
        if (core == null) {
            session = stored
            core = NavCore(stored.route)
            cadence.reset()
            // Before the first fix there is no along position to speak from, so
            // the card shows the whole route length and the first instruction.
            val first = stored.route.instructions.firstOrNull { it.startAlongMeters > 0.5 }
            NavSession.setState(
                NavUiState.Navigating(
                    remainingMeters = stored.route.distanceMeters,
                    notice = navNotice(
                        NavPhase.NAVIGATING,
                        stored.route.distanceMeters,
                        first,
                        first?.startAlongMeters,
                    ),
                ),
            )
        }
        requestLocation(cadence.policy)
        return START_STICKY
    }

    private fun onFix(location: Location) {
        val navCore = core ?: return
        if (finished) return
        val point = GeoPoint(location.latitude, location.longitude)
        NavSession.setPosition(point)
        NavSession.setLastFixAt(System.currentTimeMillis())
        val fix = Fix(
            point = point,
            // An unknown speed must not read as "moving fast": Fix treats 0.0 as
            // stationary, which is the safe direction for both the guidance
            // freeze and the cadence relaxation.
            speedMetersPerSecond = if (location.hasSpeed()) location.speed.toDouble().coerceAtLeast(0.0) else 0.0,
            timestampMillis = if (location.time > 0L) location.time else System.currentTimeMillis(),
        )
        for (event in navCore.onFix(fix)) handle(event)
        // Arrival stops the service inside handle(); nothing below should run
        // against a ride that just ended.
        if (finished) return
        // Never let a fix undo the pause: the cadence tracker would ask for 1Hz.
        requestLocation(if (paused) pausedLocationPolicy() else cadence.onFix(fix))
        publish(force = false)
    }

    private fun handle(event: NavEvent) {
        when (event) {
            is NavEvent.Announce -> voice.announce(event.text)
            NavEvent.OffRoute -> voice.announce("ルートから外れました")
            NavEvent.BackOnRoute -> voice.announce("ルートに戻りました")
            is NavEvent.RerouteRequested -> requestReroute()
            NavEvent.Arrived -> arrive()
        }
    }

    /**
     * §6.3: reroute from where the rider actually is to the destination the
     * stored route ends at. Earlier via points are dropped — they were points on
     * a line the rider has already left, and re-sending them would ask the
     * router to go back for them.
     */
    private fun requestReroute() {
        if (rerouting) return
        val current = session ?: return
        val from = NavSession.position.value ?: return
        val target = current.waypoints.lastOrNull() ?: return
        if (!AppConfig.hasApiEndpoint) return
        rerouting = true
        publish(force = true)
        rerouteJob = scope.launch {
            val result = routeClient.fetchRoute(listOf(from, target))
            rerouting = false
            result
                .onSuccess { response ->
                    val navCore = core
                    if (navCore != null) {
                        navCore.replaceRoute(response.route)
                        val waypoints = listOf(from, target)
                        session = StoredRoute(waypoints, response.route, response.json)
                        store.save(waypoints, response.json)
                        voice.announce("新しいルートです")
                    }
                }
                .onFailure {
                    // §6.3: the route is kept and the rider is told to come back
                    // to it. A failed reroute never erases the line, because a
                    // dropped connection must not end the guidance.
                    voice.announce("ルートに戻ってください")
                }
            publish(force = true)
        }
    }

    private fun arrive() {
        finished = true
        rerouteJob?.cancel()
        voice.announce("目的地に到着しました")
        NavSession.setState(NavUiState.Arrived)
        store.clear()
        stopAsDone()
    }

    private fun stopNavigation() {
        finished = true
        rerouteJob?.cancel()
        store.clear()
        stopAsDone()
    }

    private fun stopAsDone() {
        finished = true
        runCatching { locationClient.removeLocationUpdates(locationCallback) }
        if (foreground) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            foreground = false
        }
        stopSelf()
    }

    /**
     * Re-issues the location request only when the policy actually changes:
     * `requestLocationUpdates` replaces the previous registration for the same
     * callback, and calling it on every 1Hz fix would be a needless IPC per fix.
     */
    private fun requestLocation(policy: LocationPolicy) {
        if (finished) return
        // Written inline rather than through a helper: lint only accepts a
        // permission guard it can see in the calling method.
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            // Without a fix there is nothing to guide; the activity asked for
            // the permission before starting us, so this is a revoked grant.
            stopAsDone()
            return
        }
        if (policy == appliedPolicy) return
        appliedPolicy = policy
        val request = LocationRequest.Builder(policy.intervalMillis)
            .setPriority(
                if (policy.highAccuracy) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY,
            )
            .setMinUpdateIntervalMillis(policy.intervalMillis)
            .build()
        runCatching { locationClient.requestLocationUpdates(request, locationCallback, Looper.getMainLooper()) }
    }

    private fun publish(force: Boolean) {
        val navCore = core ?: return
        publish(stateFor(navCore), force)
    }

    private fun publish(state: NavUiState, force: Boolean) {
        NavSession.setState(state)
        updateNotification(state, force)
    }

    private fun stateFor(navCore: NavCore): NavUiState {
        val remaining = navCore.remainingMeters
        val next = navCore.route.instructions.firstOrNull { it.startAlongMeters > navCore.alongMeters + 0.5 }
        val toNext = next?.let { it.startAlongMeters - navCore.alongMeters }
        val notice = navNotice(navCore.phase, remaining, next, toNext, rerouting)
        return when (navCore.phase) {
            NavPhase.ARRIVED -> NavUiState.Arrived
            NavPhase.OFF_ROUTE ->
                if (rerouting) NavUiState.Rerouting(remaining, notice) else NavUiState.OffRoute(remaining, notice)
            NavPhase.NAVIGATING -> NavUiState.Navigating(remaining, notice)
        }
    }

    private fun createChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(CHANNEL_ID, "ナビゲーション", NotificationManager.IMPORTANCE_LOW).apply {
            setShowBadge(false)
            enableVibration(false)
            setSound(null, null)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        manager.createNotificationChannel(channel)
    }

    private fun startAsForeground() {
        val notification = buildNotification(
            NavNotice("Cycload ナビ", "案内を準備しています"),
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        foreground = true
    }

    /**
     * §7.2: at most one rewrite per minute while the screen is off. A visible
     * screen gets every change; a dark one gets the throttled version, because
     * each notify wakes the system UI process.
     */
    private fun updateNotification(state: NavUiState, force: Boolean) {
        // After arrival or a stop the notification is already removed; posting
        // again would leave an orphan ongoing notification behind.
        if (finished) return
        val now = System.currentTimeMillis()
        val screenOn = (getSystemService(Context.POWER_SERVICE) as PowerManager).isInteractive
        if (!force && !shouldRefreshNotice(now, lastNoticeAtMillis, screenOn)) return
        lastNoticeAtMillis = now
        val notice = when (state) {
            is NavUiState.Navigating -> state.notice
            is NavUiState.OffRoute -> state.notice
            is NavUiState.Rerouting -> state.notice
            NavUiState.Arrived -> NavNotice("到着", "目的地に到着しました")
            else -> NavNotice("Cycload ナビ", "案内を準備しています")
        }
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        runCatching { manager.notify(NOTIFICATION_ID, buildNotification(notice)) }
    }

    private fun buildNotification(notice: NavNotice): Notification {
        val contentIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, NavService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_nav_notification)
            .setContentTitle(notice.title)
            .setContentText(notice.text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(notice.text))
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setShowWhen(false)
            // Stopping from the lock screen is the only control a screen-off
            // rider has; without it the ride can only be ended by unlocking.
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "停止", stopIntent)
            .build()
    }

    override fun onDestroy() {
        scope.cancel()
        rerouteJob?.cancel()
        runCatching { locationClient.removeLocationUpdates(locationCallback) }
        voice.release()
        // An arrival outlives the service: the UI still has to say 到着しました.
        if (NavSession.state.value !is NavUiState.Arrived) NavSession.reset()
        super.onDestroy()
    }

    companion object {
        const val ACTION_STOP = "jp.cycload.navapp.action.STOP_NAVIGATION"
        const val ACTION_PAUSE = "jp.cycload.navapp.action.PAUSE_NAVIGATION"
        const val ACTION_RESUME = "jp.cycload.navapp.action.RESUME_NAVIGATION"
        private const val CHANNEL_ID = "cycload_navigation"
        private const val NOTIFICATION_ID = 42

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, NavService::class.java))
        }

        /**
         * Stops through the service itself rather than `stopService`, so the
         * cleanup that removes the foreground notification runs on every path
         * (the user's 停止, the notification action, and a recall from the UI).
         */
        fun stop(context: Context) {
            send(context, ACTION_STOP)
        }

        fun pause(context: Context) {
            send(context, ACTION_PAUSE)
        }

        fun resume(context: Context) {
            send(context, ACTION_RESUME)
        }

        private fun send(context: Context, action: String) {
            runCatching { context.startService(Intent(context, NavService::class.java).setAction(action)) }
        }
    }
}
