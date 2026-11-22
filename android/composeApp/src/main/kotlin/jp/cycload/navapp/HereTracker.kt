package jp.cycload.navapp

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.os.Looper
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority

/**
 * The rider's own position while the app is in the foreground and no ride is
 * running: the map puck, the initial camera target and the `from` of a
 * long-press destination all need it.
 *
 * It is deliberately separate from NavService's 1Hz stream: that one exists to
 * keep guidance alive with the screen off and is the expensive one, while this
 * one runs at 3s BALANCED only while the activity is started. MainActivity stops
 * it as soon as the service owns the position (design spec §7.2, single owner
 * §6.5).
 */
class HereTracker(context: Context, private val onFix: (Location) -> Unit) {
    private val context = context.applicationContext
    private val client = LocationServices.getFusedLocationProviderClient(this.context)
    private var running = false

    private val callback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            result.lastLocation?.let(onFix)
        }
    }

    fun start() {
        // The check is written out here even though hasLocationPermission()
        // exists: lint only recognises a permission guard it can see in the same
        // method, and a suppressed MissingPermission would hide a real one later.
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (running || !granted) return
        val request = LocationRequest.Builder(3_000L)
            .setPriority(Priority.PRIORITY_BALANCED_POWER_ACCURACY)
            .setMinUpdateDistanceMeters(2f)
            .build()
        // Only claim to be running when the request actually went out, so a
        // SecurityException does not silently block every later start().
        running = runCatching {
            client.requestLocationUpdates(request, callback, Looper.getMainLooper())
        }.isSuccess
    }

    fun stop() {
        if (!running) return
        running = false
        runCatching { client.removeLocationUpdates(callback) }
    }

    fun hasLocationPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
}
