package jp.cycload.navapp

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import jp.cycload.navcore.GeoPoint
import org.maplibre.android.annotations.Polyline
import org.maplibre.android.annotations.PolylineOptions
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView

/**
 * The map surface: MapLibre with the OpenFreeMap style, life-cycle wired by
 * hand because MapView is a plain View, and attribution that is a Compose
 * overlay rather than MapLibre's expandable attribution icon. The text is
 * always on screen, including before a style has loaded.
 */
@Composable
fun CycloadMap(styleUrl: String, route: List<GeoPoint>, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val mapView = remember { MapView(context).apply { onCreate(null) } }
    val polyline = remember { mutableStateOf<Polyline?>(null) }
    var map by remember { mutableStateOf<MapLibreMap?>(null) }
    var styleLoaded by remember { mutableStateOf(false) }

    DisposableEffect(lifecycleOwner, mapView) {
        val lifecycle = lifecycleOwner.lifecycle
        var destroyed = false
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> mapView.onStart()
                Lifecycle.Event.ON_RESUME -> mapView.onResume()
                Lifecycle.Event.ON_PAUSE -> mapView.onPause()
                Lifecycle.Event.ON_STOP -> mapView.onStop()
                Lifecycle.Event.ON_DESTROY -> {
                    destroyed = true
                    mapView.onDestroy()
                }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) mapView.onStart()
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) mapView.onResume()
        onDispose {
            lifecycle.removeObserver(observer)
            if (!destroyed) mapView.onDestroy()
        }
    }

    Box(modifier = modifier) {
        AndroidView(
            factory = {
                mapView.also { view ->
                    view.getMapAsync { ready ->
                        ready.uiSettings.setAttributionEnabled(true)
                        map = ready
                    }
                }
            },
            modifier = Modifier.fillMaxSize(),
        )

        // Attribution sits outside the MapView so it cannot be collapsed away.
        // Right side keeps MapLibre's own expandable attribution icon tappable.
        Text(
            text = "© OpenStreetMap contributors (ODbL) · OpenFreeMap",
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .background(Color.White.copy(alpha = 0.85f))
                .padding(horizontal = 6.dp, vertical = 3.dp),
            fontSize = 11.sp,
            color = Color(0xFF171717),
        )
    }

    LaunchedEffect(map, styleUrl) {
        val ready = map ?: return@LaunchedEffect
        styleLoaded = false
        ready.setStyle(styleUrl)
    }

    DisposableEffect(mapView) {
        val listener = MapView.OnDidFinishLoadingStyleListener { styleLoaded = true }
        mapView.addOnDidFinishLoadingStyleListener(listener)
        onDispose { mapView.removeOnDidFinishLoadingStyleListener(listener) }
    }

    LaunchedEffect(map, route, styleLoaded) {
        val ready = map ?: return@LaunchedEffect
        if (styleLoaded) drawRoute(ready, route, polyline)
    }
}

private fun drawRoute(
    map: MapLibreMap,
    route: List<GeoPoint>,
    holder: MutableState<Polyline?>,
) {
    holder.value?.remove()
    holder.value = null
    if (route.size >= 2) {
        holder.value = map.addPolyline(
            PolylineOptions()
                .addAll(route.map { LatLng(it.latitude, it.longitude) })
                .width(5f)
                .color(android.graphics.Color.rgb(10, 10, 10)),
        )
    }
    val first = route.firstOrNull() ?: return
    map.cameraPosition = CameraPosition.Builder()
        .target(LatLng(first.latitude, first.longitude))
        .zoom(13.0)
        .build()
}
