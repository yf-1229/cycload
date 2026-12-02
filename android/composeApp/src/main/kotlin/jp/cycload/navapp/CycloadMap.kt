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
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import jp.cycload.navcore.GeoPoint
import org.maplibre.android.annotations.Marker
import org.maplibre.android.annotations.MarkerOptions
import org.maplibre.android.annotations.Polyline
import org.maplibre.android.annotations.PolylineOptions
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView

/**
 * The map surface: MapLibre with the OpenFreeMap style, life-cycle wired by
 * hand because MapView is a plain View, and attribution that is a Compose
 * overlay rather than MapLibre's expandable attribution icon. The text is
 * always on screen, including before a style has loaded.
 *
 * Long-press is the destination input (§8); the caller decides whether the
 * tap becomes a route. The current-location and destination markers are
 * annotations, never route data.
 */
@Composable
fun CycloadMap(
    styleUrl: String,
    route: List<GeoPoint>,
    current: GeoPoint? = null,
    bearing: Double? = null,
    destination: GeoPoint? = null,
    follow: Boolean = false,
    onLongPress: (GeoPoint) -> Unit = {},
    onMapClick: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentLabel = stringResource(R.string.map_current_location)
    val destinationLabel = stringResource(R.string.map_destination_marker)
    val mapView = remember { MapView(context).apply { onCreate(null) } }
    val polyline = remember { mutableStateOf<Polyline?>(null) }
    val destinationMarker = remember { mutableStateOf<Marker?>(null) }
    val currentMarker = remember { mutableStateOf<Marker?>(null) }
    var map by remember { mutableStateOf<MapLibreMap?>(null) }
    var styleLoaded by remember { mutableStateOf(false) }
    val longPress by rememberUpdatedState(onLongPress)
    val mapClick by rememberUpdatedState(onMapClick)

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

    DisposableEffect(map) {
        val ready = map ?: return@DisposableEffect onDispose { }
        val listener = MapLibreMap.OnMapLongClickListener { latLng ->
            longPress(GeoPoint(latLng.latitude, latLng.longitude))
            true
        }
        ready.addOnMapLongClickListener(listener)
        val clickListener = MapLibreMap.OnMapClickListener {
            mapClick()
            true
        }
        ready.addOnMapClickListener(clickListener)
        onDispose {
            ready.removeOnMapLongClickListener(listener)
            ready.removeOnMapClickListener(clickListener)
        }
    }

    LaunchedEffect(map, route, styleLoaded) {
        val ready = map ?: return@LaunchedEffect
        if (styleLoaded) drawRoute(ready, route, polyline)
    }

    LaunchedEffect(map, current, styleLoaded, currentLabel) {
        val ready = map ?: return@LaunchedEffect
        if (!styleLoaded) return@LaunchedEffect
        currentMarker.value = placeMarker(ready, currentMarker.value, current, currentLabel)
    }

    LaunchedEffect(map, current, bearing, styleLoaded, follow) {
        val ready = map ?: return@LaunchedEffect
        val point = current ?: return@LaunchedEffect
        if (!styleLoaded || !follow) return@LaunchedEffect
        // While navigating, follow the rider and keep their heading up (§8).
        // Preview and the tapped overview keep the route fit instead.
        val position = CameraPosition.Builder()
            .target(LatLng(point.latitude, point.longitude))
            .zoom(16.5)
            .bearing(bearing ?: 0.0)
            .build()
        ready.animateCamera(CameraUpdateFactory.newCameraPosition(position), 700)
    }

    LaunchedEffect(map, follow, styleLoaded) {
        val ready = map ?: return@LaunchedEffect
        if (!styleLoaded || follow || route.isEmpty()) return@LaunchedEffect
        // Tapping during navigation switches to the whole-route view; the next
        // tap returns to follow.
        fitRoute(ready, route)
    }

    LaunchedEffect(map, destination, styleLoaded, destinationLabel) {
        val ready = map ?: return@LaunchedEffect
        if (!styleLoaded) return@LaunchedEffect
        destinationMarker.value = placeMarker(ready, destinationMarker.value, destination, destinationLabel)
    }
}

private fun placeMarker(
    map: MapLibreMap,
    marker: Marker?,
    point: GeoPoint?,
    title: String,
): Marker? {
    if (point == null) {
        marker?.remove()
        return null
    }
    val position = LatLng(point.latitude, point.longitude)
    if (marker != null) {
        marker.position = position
        return marker
    }
    return map.addMarker(MarkerOptions().position(position).title(title))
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
    fitRoute(map, route)
}

private fun fitRoute(map: MapLibreMap, route: List<GeoPoint>) {
    val first = route.firstOrNull() ?: return
    if (route.size == 1) {
        map.cameraPosition = CameraPosition.Builder()
            .target(LatLng(first.latitude, first.longitude))
            .zoom(15.0)
            .build()
        return
    }
    val bounds = LatLngBounds.Builder().apply {
        for (point in route) include(LatLng(point.latitude, point.longitude))
    }.build()
    runCatching {
        map.moveCamera(CameraUpdateFactory.newLatLngBounds(bounds, 48))
    }.onFailure {
        map.cameraPosition = CameraPosition.Builder()
            .target(LatLng(first.latitude, first.longitude))
            .zoom(13.0)
            .build()
    }
}
