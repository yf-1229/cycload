package jp.cycload.navapp

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import jp.cycload.navcore.Fix
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.LocationPace
import jp.cycload.navcore.LocationPacing
import jp.cycload.navcore.LocationPriority
import jp.cycload.navcore.NavCore
import jp.cycload.navcore.NavEvent
import jp.cycload.navcore.NavPhase
import jp.cycload.navcore.ReroutePlan
import jp.cycload.navcore.bearingDegrees
import jp.cycload.navcore.distanceMeters
import jp.cycload.navcore.formatDistance
import jp.cycload.navcore.guidanceText
import jp.cycload.navcore.speechChunks
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.max

/**
 * Phase 4 (design spec §6–§8): the foreground service is the single owner of
 * the NavCore session. It feeds FusedLocation fixes in, plays the resulting
 * events, keeps the notification honest with the screen off, and reroutes
 * without ever discarding the current line. The activity only reads
 * [NavSession.state] (§6.5).
 */
class NavService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var fused: FusedLocationProviderClient
    private lateinit var routeClient: RouteClient
    private lateinit var notificationManager: NotificationManager

    private var core: NavCore? = null
    private var pacing = LocationPacing()
    private var source = RouteSource.APP
    private var waypoints: List<GeoPoint> = emptyList()
    private var lastFix: Fix? = null
    private var lastBearing: Double? = null
    private var paused = false
    private var rerouting = false
    private var arrived = false
    private var stopping = false
    private var pendingStop = false
    private var keepStateOnDestroy = false
    private var nextText: String? = null
    private var lastNotificationAt = 0L
    private var rerouteJob: Job? = null
    private var tickerJob: Job? = null
    private var stopJob: Job? = null
    private var locationGeneration = 0

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var voiceAvailable = true
    private var utteranceCounter = 0
    private var utterancesOutstanding = 0
    private var audioManager: AudioManager? = null
    private var audioFocus: AudioFocusRequest? = null
    private var duckGuard: Job? = null
    private var tone: ToneGenerator? = null
    private var vibrator: Vibrator? = null

    override fun onCreate() {
        super.onCreate()
        fused = LocationServices.getFusedLocationProviderClient(this)
        routeClient = RouteClient(BuildConfig.API_ENDPOINT, resources = resources, client = CycloadHttp.create(this))
        notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
        createChannel()
        initTts()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                if (core == null) stopSelf() else stopNavigation()
                return START_NOT_STICKY
            }
            ACTION_PAUSE, ACTION_RESUME -> {
                if (core == null) {
                    stopSelf()
                } else {
                    setPaused(intent.action == ACTION_PAUSE)
                }
                return START_NOT_STICKY
            }
        }

        val request = NavSession.take()
        if (request == null) {
            // Never resurrect a navigation without its route (START_NOT_STICKY
            // plus this guard); a half-restored session with no line would
            // announce turns from nowhere. Still satisfy the
            // startForegroundService contract before stopping.
            startAsForeground()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        startAsForeground()
        if (stopping) return START_NOT_STICKY
        begin(request)
        return START_NOT_STICKY
    }

    // ---- session -----------------------------------------------------------

    private fun begin(request: LaunchRequest) {
        core = NavCore(request.route)
        source = request.source
        waypoints = request.waypoints
        pacing = LocationPacing()
        lastFix = null
        lastBearing = null
        paused = false
        rerouting = false
        arrived = false
        stopping = false
        pendingStop = false
        keepStateOnDestroy = false
        stopJob?.cancel()
        stopJob = null
        nextText = null
        lastNotificationAt = 0L
        tts?.stop()
        duckGuard?.cancel()
        duckGuard = null
        utterancesOutstanding = 0
        abandonDuck()

        NavSession.publish(
            NavUiState(
                phase = NavPhaseUi.NAVIGATING,
                route = request.route,
                remainingMeters = request.route.distanceMeters,
                voiceAvailable = voiceAvailable,
            ),
        )
        startTicker()
        startLocation(pacing.current())
        updateNotification(force = true)
    }

    private fun stopNavigation() {
        if (stopping) return
        stopping = true
        stopLocation()
        tickerJob?.cancel()
        rerouteJob?.cancel()
        tts?.stop()
        NavSession.reset()
        stopForeground(STOP_FOREGROUND_REMOVE)
        notificationManager.cancel(NOTIFICATION_ID)
        stopSelf()
    }

    private fun setPaused(shouldPause: Boolean) {
        if (paused == shouldPause) return
        paused = shouldPause
        val pace = if (shouldPause) pacing.pause() else pacing.resume()
        startLocation(pace)
        publishState()
        updateNotification(force = true)
    }

    // ---- location ----------------------------------------------------------

    private val locationCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            result.lastLocation?.let(::onLocation)
        }
    }

    private fun onLocation(location: android.location.Location) {
        if (stopping || arrived) return
        val point = GeoPoint(location.latitude, location.longitude)
        val timestamp = location.elapsedRealtimeNanos / 1_000_000L
        val speed = if (location.hasSpeed()) {
            location.speed.toDouble()
        } else {
            val previous = lastFix
            if (previous != null) {
                val seconds = (timestamp - previous.timestampMillis).coerceAtLeast(1L) / 1000.0
                distanceMeters(previous.point, point) / seconds
            } else {
                0.0
            }
        }
        val fix = Fix(point = point, speedMetersPerSecond = speed, timestampMillis = timestamp)
        lastBearing = if (location.hasBearing()) {
            location.bearing.toDouble()
        } else {
            lastFix?.takeIf { distanceMeters(it.point, point) > 1.0 }?.let { bearingDegrees(it.point, point) } ?: lastBearing
        }
        lastFix = fix

        // §7.2: moving 1Hz high accuracy, 30s stopped 5s balanced.
        pacing.onFix(timestamp, speed)?.let { startLocation(it) }

        val session = core ?: return
        val hadGuidance = NavSession.state.value.nextText != null
        val events = session.onFix(fix)
        for (event in events) {
            when (event) {
                is NavEvent.Announce -> {
                    nextText = event.text
                    speak(event.text)
                    vibrate()
                }
                NavEvent.OffRoute -> {
                    nextText = "ルートから外れました"
                    speak("ルートから外れました")
                    vibrate()
                }
                is NavEvent.RerouteRequested -> requestReroute(event.attempt)
                NavEvent.BackOnRoute -> Unit
                NavEvent.Arrived -> {
                    arrive()
                    return
                }
            }
        }
        publishState()
        val phaseChanged = events.any { it is NavEvent.OffRoute || it is NavEvent.BackOnRoute }
        updateNotification(force = !hadGuidance || phaseChanged)
    }

    @SuppressLint("MissingPermission")
    private fun startLocation(pace: LocationPace) {
        val generation = ++locationGeneration
        val fineGranted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_FINE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED
        val priority = if (pace.priority == LocationPriority.HIGH_ACCURACY && fineGranted) {
            Priority.PRIORITY_HIGH_ACCURACY
        } else {
            Priority.PRIORITY_BALANCED_POWER_ACCURACY
        }
        val request = LocationRequest.Builder(priority, pace.intervalMillis)
            .setMinUpdateIntervalMillis(pace.intervalMillis)
            .setWaitForAccurateLocation(false)
            .build()
        try {
            fused.removeLocationUpdates(locationCallback).addOnCompleteListener {
                if (generation != locationGeneration || stopping || arrived) return@addOnCompleteListener
                try {
                    fused.requestLocationUpdates(request, locationCallback, Looper.getMainLooper())
                } catch (error: SecurityException) {
                    failMissingPermission()
                }
            }
        } catch (error: SecurityException) {
            failMissingPermission()
        }
    }

    @SuppressLint("MissingPermission")
    private fun stopLocation() {
        locationGeneration++
        runCatching { fused.removeLocationUpdates(locationCallback) }
    }

    private fun failMissingPermission() {
        if (stopping) return
        stopping = true
        keepStateOnDestroy = true
        tickerJob?.cancel()
        rerouteJob?.cancel()
        core = null
        NavSession.publish(
            NavSession.state.value.copy(
                phase = NavPhaseUi.IDLE,
                banner = getString(R.string.banner_no_location_permission),
                route = null,
            ),
        )
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    // ---- reroute -----------------------------------------------------------

    private fun requestReroute(attempt: Int) {
        if (rerouting || stopping) return
        val current = lastFix?.point ?: return
        val session = core ?: return
        val plan = if (source == RouteSource.WEB && waypoints.size >= 2) {
            ReroutePlan.external(current, waypoints)
        } else {
            val destination = waypoints.lastOrNull() ?: session.route.points.last()
            ReroutePlan.appDestination(current, destination)
        }
        rerouting = true
        publishState()
        updateNotification(force = true)
        Log.d(TAG, "reroute attempt=$attempt")
        rerouteJob = scope.launch {
            val result = routeClient.fetchRoute(plan.from, plan.vias, plan.to)
            rerouting = false
            result.onSuccess { route ->
                if (stopping || arrived) return@onSuccess
                session.onRerouteSucceeded(route)
                nextText = "新しいルートです"
                speak("新しいルートです")
                vibrate()
                publishState()
                updateNotification(force = true)
            }.onFailure { error ->
                if (stopping || arrived) return@onFailure
                // The route stays; only the next retry moves. A 429's
                // Retry-After is honoured when longer than 15s (§6.3).
                val retryAfter = (error as? RouteClient.RouteClientException)?.retryAfterSeconds
                session.onRerouteFailed(SystemClock.elapsedRealtime(), retryAfter)
                publishState()
                updateNotification(force = true)
            }
        }
    }

    // ---- state and notification -------------------------------------------

    private fun publishState() {
        val session = core ?: return
        val current = lastFix?.point
        val phase = when (session.phase) {
            NavPhase.ARRIVED -> NavPhaseUi.ARRIVED
            NavPhase.OFF_ROUTE -> if (rerouting) NavPhaseUi.REROUTING else NavPhaseUi.OFF_ROUTE
            NavPhase.NAVIGATING -> if (rerouting) NavPhaseUi.REROUTING else NavPhaseUi.NAVIGATING
        }
        NavSession.publish(
            NavSession.state.value.copy(
                phase = phase,
                route = session.route,
                current = current,
                bearing = lastBearing,
                remainingMeters = session.remainingMeters,
                nextText = nextGuidance(session) ?: nextText,
                banner = if (session.phase == NavPhase.OFF_ROUTE && !rerouting) offRouteBanner(session) else null,
                paused = paused,
                voiceAvailable = voiceAvailable,
            ),
        )
    }

    /** The next maneuver itself, not the last band that fired (§8 notification). */
    private fun nextGuidance(session: NavCore): String? {
        val instruction = session.route.instructions.firstOrNull {
            it.startAlongMeters > session.alongMeters + 0.5
        } ?: return if (session.remainingMeters > 1.0) {
            "目的地まで ${formatDistance(session.remainingMeters)}"
        } else {
            null
        }
        val toTurn = (instruction.startAlongMeters - session.alongMeters).coerceAtLeast(0.0)
        if (instruction.sign == 4) return "目的地まで ${formatDistance(toTurn)}"
        return guidanceText(instruction, toTurn, bandMeters = 200.0)
    }

    private fun offRouteBanner(session: NavCore): String {
        val seconds = session.secondsUntilReroute(SystemClock.elapsedRealtime())
        return if (seconds != null) {
            getString(R.string.nav_return_to_route_retry, seconds)
        } else {
            getString(R.string.nav_return_to_route)
        }
    }

    private fun startTicker() {
        tickerJob?.cancel()
        tickerJob = scope.launch {
            while (isActive) {
                delay(1_000)
                val session = core ?: break
                if (session.phase == NavPhase.OFF_ROUTE && !rerouting) {
                    // The retry schedule must not depend on a new GPS fix: a
                    // rider stopped while off route still gets the attempt.
                    for (event in session.onTick(SystemClock.elapsedRealtime())) {
                        if (event is NavEvent.RerouteRequested) requestReroute(event.attempt)
                    }
                    publishState()
                    updateNotification()
                }
            }
        }
    }

    private fun updateNotification(force: Boolean = false) {
        val now = SystemClock.elapsedRealtime()
        if (!force && now - lastNotificationAt < NOTIFICATION_INTERVAL_MS) return
        lastNotificationAt = now
        val state = NavSession.state.value
        if (state.phase == NavPhaseUi.ARRIVED) {
            notificationManager.cancel(NOTIFICATION_ID)
            return
        }
        runCatching { notificationManager.notify(NOTIFICATION_ID, buildNotification(state)) }
    }

    private fun buildNotification(state: NavUiState): Notification {
        val title = state.nextText ?: getString(R.string.nav_notification_active)
        val remaining = getString(R.string.nav_notification_remaining, formatDistance(state.remainingMeters))
        val text = state.banner ?: remaining
        val contentIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle(title)
            .setContentText(text)
            .setSubText(remaining)
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_NAVIGATION)
            .build()
    }

    private fun createChannel() {
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.nav_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.nav_channel_description)
            setShowBadge(false)
        }
        notificationManager.createNotificationChannel(channel)
    }

    private fun startAsForeground() {
        val contentIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle(getString(R.string.nav_notification_title))
            .setContentText(getString(R.string.nav_notification_preparing))
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_NAVIGATION)
            .build()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (error: Exception) {
            // The OS refused the foreground start (e.g. location permission
            // revoked between the tap and the service). Say so and stop
            // instead of crashing the process.
            keepStateOnDestroy = true
            stopping = true
            core = null
            NavSession.publish(
                NavSession.state.value.copy(
                    phase = NavPhaseUi.IDLE,
                    banner = getString(R.string.banner_service_start_failed),
                    route = null,
                ),
            )
            stopSelf()
        }
    }

    // ---- voice / haptics ---------------------------------------------------

    private fun initTts() {
        tts = TextToSpeech(this) { status ->
            if (status == TextToSpeech.SUCCESS) {
                val engine = tts
                if (engine != null) {
                    val language = engine.setLanguage(Locale.JAPANESE)
                    voiceAvailable = language != TextToSpeech.LANG_MISSING_DATA &&
                        language != TextToSpeech.LANG_NOT_SUPPORTED
                    engine.setSpeechRate(0.95f)
                    engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(utteranceId: String?) = Unit

                        override fun onDone(utteranceId: String?) = onUtteranceFinished()

                        override fun onStop(utteranceId: String?, interrupted: Boolean) =
                            onUtteranceFinished()

                        @Deprecated("Deprecated by the platform; the int overload is used on API 21+.")
                        override fun onError(utteranceId: String?) = onUtteranceFinished()

                        override fun onError(utteranceId: String?, errorCode: Int) = onUtteranceFinished()
                    })
                    ttsReady = true
                }
            } else {
                voiceAvailable = false
                ttsReady = false
            }
            NavSession.publish(NavSession.state.value.copy(voiceAvailable = voiceAvailable))
        }
    }

    private fun speak(text: String) {
        val engine = tts
        if (!ttsReady || !voiceAvailable || engine == null) {
            // §6.2: no Japanese voice means beep + vibration, never silence.
            beep()
            return
        }
        requestDuck()
        val params = Bundle().apply {
            putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC)
        }
        speechChunks(text).forEachIndexed { index, chunk ->
            val mode = if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            val id = "nav-${++utteranceCounter}"
            utterancesOutstanding++
            val result = engine.speak(chunk, mode, params, id)
            if (result != TextToSpeech.SUCCESS) {
                // No callback will arrive for a rejected utterance.
                utterancesOutstanding = max(0, utterancesOutstanding - 1)
            }
        }
        if (utterancesOutstanding == 0) {
            abandonDuck()
        } else {
            // The callback count can leak when an engine flushes a queue
            // without calling onStop for every entry; never leave music ducked.
            duckGuard?.cancel()
            duckGuard = scope.launch {
                delay(12_000)
                utterancesOutstanding = 0
                abandonDuck()
            }
        }
    }

    private fun onUtteranceFinished() {
        scope.launch {
            utterancesOutstanding = max(0, utterancesOutstanding - 1)
            if (utterancesOutstanding == 0) {
                abandonDuck()
                if (pendingStop) stopSelf()
            }
        }
    }

    private fun requestDuck() {
        val manager = audioManager ?: return
        if (audioFocus != null) return
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setWillPauseWhenDucked(false)
            .setOnAudioFocusChangeListener { }
            .build()
        audioFocus = request
        manager.requestAudioFocus(request)
    }

    private fun abandonDuck() {
        val request = audioFocus ?: return
        audioManager?.abandonAudioFocusRequest(request)
        audioFocus = null
    }

    private fun beep() {
        runCatching {
            if (tone == null) tone = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 75)
            tone?.startTone(ToneGenerator.TONE_PROP_BEEP2, 150)
        }
    }

    private fun vibrate() {
        val device = vibrator ?: return
        runCatching {
            device.vibrate(VibrationEffect.createOneShot(180, VibrationEffect.DEFAULT_AMPLITUDE))
        }
    }

    // ---- arrival / teardown ------------------------------------------------

    private fun arrive() {
        if (arrived) return
        arrived = true
        pendingStop = true
        stopLocation()
        tickerJob?.cancel()
        rerouteJob?.cancel()
        val session = core ?: return
        nextText = "目的地に到着しました"
        speak("目的地に到着しました")
        vibrate()
        NavSession.publish(
            NavSession.state.value.copy(
                phase = NavPhaseUi.ARRIVED,
                route = session.route,
                current = lastFix?.point,
                bearing = lastBearing,
                remainingMeters = 0.0,
                nextText = nextText,
                banner = null,
                paused = paused,
                voiceAvailable = voiceAvailable,
            ),
        )
        // §8: the arrival clears the ongoing notification.
        stopForeground(STOP_FOREGROUND_REMOVE)
        notificationManager.cancel(NOTIFICATION_ID)
        // Let the arrival line finish before the TTS engine is torn down.
        stopJob = scope.launch {
            delay(6_000)
            stopSelf()
        }
    }

    override fun onDestroy() {
        stopping = true
        stopLocation()
        tickerJob?.cancel()
        rerouteJob?.cancel()
        stopJob?.cancel()
        duckGuard?.cancel()
        abandonDuck()
        runCatching { tts?.stop() }
        runCatching { tts?.shutdown() }
        tts = null
        runCatching { tone?.release() }
        tone = null
        runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
        notificationManager.cancel(NOTIFICATION_ID)
        if (!arrived && !keepStateOnDestroy) NavSession.reset()
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        const val ACTION_STOP = "jp.cycload.navapp.STOP"
        const val ACTION_PAUSE = "jp.cycload.navapp.PAUSE"
        const val ACTION_RESUME = "jp.cycload.navapp.RESUME"
        private const val CHANNEL_ID = "cycload_navigation"
        private const val NOTIFICATION_ID = 42
        private const val NOTIFICATION_INTERVAL_MS = 60_000L
        private const val TAG = "CycloadNavService"
    }
}
