package jp.cycload.navapp

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Phase 4 skeleton (design spec §6, §7). The service is the single owner of the
 * NavCore session: it feeds FusedLocation fixes in, and emits the resulting
 * events (voice lines, off-route notices, reroute requests, arrival) as a
 * StateFlow that both the notification and the UI observe — the design spec's
 * answer to service/UI split-brain (§6.5).
 *
 * Still to be implemented, in order, on a device:
 *  - FusedLocationProviderClient wiring (1Hz HIGH_ACCURACY in motion,
 *    BALANCED/5s when stationary for 30s — §7.2)
 *  - TextToSpeech(ja-JP) with beep+vibration fallback when no voice exists
 *  - Notification updates throttled to once per minute while the screen is off
 *  - Battery measurement per §7.1 before any 省電力 claim
 */
class NavService : Service() {
    private val session = MutableStateFlow<NavUiState>(NavUiState.Idle)
    val state: StateFlow<NavUiState> get() = session.asStateFlow()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        createChannel()
        startAsForeground()
        // TODO(Phase 4):
        //  1. NavRoute from the intent (id: EXTRA_ROUTE_JSON).
        //  2. NavCore(route) and a location callback that calls onFix(fix) and
        //     applies events: Announce → TTS, OffRoute/RerouteRequested →
        //     RouteClient reroute, Arrived → stopSelf.
        return START_STICKY
    }

    private fun createChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "ナビゲーション", NotificationManager.IMPORTANCE_LOW),
        )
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
            .setContentTitle("Cycload ナビ")
            .setContentText("案内を準備しています")
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    companion object {
        const val EXTRA_ROUTE_JSON = "route_json"
        private const val CHANNEL_ID = "cycload_navigation"
        private const val NOTIFICATION_ID = 42
    }
}

sealed interface NavUiState {
    data object Idle : NavUiState
    data class Navigating(val remainingMeters: Double, val nextText: String) : NavUiState
    data object OffRouteHint : NavUiState
    data object Arrived : NavUiState
}
