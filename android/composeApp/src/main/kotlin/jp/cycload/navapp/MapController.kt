package jp.cycload.navapp

import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.RouteGeoJson
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.sources.GeoJsonSource

/**
 * Owns the MapLibre overlays a ride needs: the route line, the destination dot,
 * the long-press candidate and the rider's own dot.
 *
 * It stores the desired state instead of pushing straight at the map, because a
 * `MapView` has no style for its first frames and every source/layer call on a
 * missing style is a silent no-op — which is how a preview line ends up blank
 * until the user happens to pan. Everything is re-applied on each style load.
 *
 * Colours are literal, not themed: the line is ink `#0a0a0a` over a white
 * casing, exactly as the web map draws the user's own route, and the
 * destination dot is the brand ember. Difficulty colours stay reserved for
 * report data (§8: colour alone must not carry meaning).
 */
class MapController {
    private var map: MapLibreMap? = null
    private var style: Style? = null
    private var routePoints: List<GeoPoint> = emptyList()
    private var destination: GeoPoint? = null
    private var candidate: GeoPoint? = null
    private var here: GeoPoint? = null

    var onLongPress: ((GeoPoint) -> Unit)? = null

    fun attach(mapView: MapView, onReady: () -> Unit = {}) {
        mapView.getMapAsync { map ->
            this.map = map
            map.addOnMapLongClickListener { latLng ->
                onLongPress?.invoke(GeoPoint(latLng.latitude, latLng.longitude))
                true
            }
            map.cameraPosition = CameraPosition.Builder()
                .target(LatLng(FALLBACK_CENTER.latitude, FALLBACK_CENTER.longitude))
                .zoom(INITIAL_ZOOM)
                .build()
            map.setStyle(Style.Builder().fromUri(AppConfig.mapStyleUrl)) { loaded ->
                style = loaded
                ensureLayers()
                sync()
                onReady()
            }
        }
    }

    fun setRoute(points: List<GeoPoint>, fitCamera: Boolean) {
        routePoints = points
        source(ROUTE_SOURCE)?.setGeoJson(RouteGeoJson.lineFeatureCollection(points))
        if (fitCamera && points.size >= 2) fit(points)
    }

    fun setDestination(point: GeoPoint?) {
        destination = point
        syncPoint(DESTINATION_SOURCE, DESTINATION_LAYERS, point)
    }

    fun setCandidate(point: GeoPoint?) {
        candidate = point
        syncPoint(CANDIDATE_SOURCE, CANDIDATE_LAYERS, point)
    }

    fun setHere(point: GeoPoint?, follow: Boolean) {
        here = point
        syncPoint(HERE_SOURCE, HERE_LAYERS, point)
        if (follow && point != null) followCamera(point)
    }

    fun centerOn(point: GeoPoint) {
        map?.cameraPosition = CameraPosition.Builder()
            .target(LatLng(point.latitude, point.longitude))
            .zoom(INITIAL_ZOOM)
            .build()
    }

    fun fit(points: List<GeoPoint>) {
        val map = map ?: return
        if (points.isEmpty()) return
        val builder = LatLngBounds.Builder()
        for (point in points) builder.include(LatLng(point.latitude, point.longitude))
        runCatching { map.animateCamera(CameraUpdateFactory.newLatLngBounds(builder.build(), FIT_PADDING_PX)) }
    }

    private fun followCamera(point: GeoPoint) {
        val map = map ?: return
        // 900ms against a 1Hz feed reads as a smooth pan; a jump every second
        // looks like a glitch. The zoom is fixed rather than speed-derived, since
        // a zoom that breathes with GPS speed is a distraction on a bicycle.
        val position = CameraPosition.Builder()
            .target(LatLng(point.latitude, point.longitude))
            .zoom(FOLLOW_ZOOM)
            .build()
        runCatching { map.animateCamera(CameraUpdateFactory.newCameraPosition(position), FOLLOW_ANIMATION_MS) }
    }

    private fun source(id: String): GeoJsonSource? = style?.getSourceAs(id)

    private fun syncPoint(sourceId: String, layerIds: List<String>, point: GeoPoint?) {
        source(sourceId)?.setGeoJson(
            if (point == null) EMPTY_COLLECTION else RouteGeoJson.pointFeatureCollection(point),
        )
        // A null point hides its layers instead of moving them to null island,
        // which MapLibre would happily draw.
        val visibility = if (point == null) "none" else "visible"
        layerIds.forEach { id -> style?.getLayer(id)?.setProperties(PropertyFactory.visibility(visibility)) }
    }

    private fun ensureLayers() {
        val style = style ?: return
        if (style.getSourceAs<GeoJsonSource>(ROUTE_SOURCE) == null) {
            style.addSource(GeoJsonSource(ROUTE_SOURCE, EMPTY_COLLECTION))
            style.addLayer(
                LineLayer(ROUTE_CASING_LAYER, ROUTE_SOURCE).withProperties(
                    PropertyFactory.lineColor(CASING_COLOR),
                    PropertyFactory.lineWidth(9f),
                    PropertyFactory.lineCap("round"),
                    PropertyFactory.lineJoin("round"),
                ),
            )
            style.addLayer(
                LineLayer(ROUTE_LAYER, ROUTE_SOURCE).withProperties(
                    PropertyFactory.lineColor(INK),
                    PropertyFactory.lineWidth(6f),
                    PropertyFactory.lineCap("round"),
                    PropertyFactory.lineJoin("round"),
                ),
            )
        }
        addPointLayers(style, DESTINATION_SOURCE, DESTINATION_LAYERS, EMBER)
        addPointLayers(style, CANDIDATE_SOURCE, CANDIDATE_LAYERS, EMBER)
        addPointLayers(style, HERE_SOURCE, HERE_LAYERS, INK)
    }

    private fun addPointLayers(style: Style, sourceId: String, layerIds: List<String>, dotColor: String) {
        if (style.getSourceAs<GeoJsonSource>(sourceId) != null) return
        style.addSource(GeoJsonSource(sourceId, EMPTY_COLLECTION))
        style.addLayer(
            CircleLayer(layerIds[0], sourceId).withProperties(
                PropertyFactory.circleRadius(10f),
                PropertyFactory.circleColor(CASING_COLOR),
            ),
        )
        style.addLayer(
            CircleLayer(layerIds[1], sourceId).withProperties(
                PropertyFactory.circleRadius(6f),
                PropertyFactory.circleColor(dotColor),
            ),
        )
    }

    private fun sync() {
        source(ROUTE_SOURCE)?.setGeoJson(RouteGeoJson.lineFeatureCollection(routePoints))
        syncPoint(DESTINATION_SOURCE, DESTINATION_LAYERS, destination)
        syncPoint(CANDIDATE_SOURCE, CANDIDATE_LAYERS, candidate)
        syncPoint(HERE_SOURCE, HERE_LAYERS, here)
    }

    companion object {
        /** 東京駅, the centre until the first fix arrives (design spec §8). */
        val FALLBACK_CENTER = GeoPoint(35.681236, 139.767125)

        private const val ROUTE_SOURCE = "cycload-route"
        private const val ROUTE_CASING_LAYER = "cycload-route-casing"
        private const val ROUTE_LAYER = "cycload-route-line"
        private const val DESTINATION_SOURCE = "cycload-destination"
        private val DESTINATION_LAYERS = listOf("cycload-destination-halo", "cycload-destination-dot")
        private const val CANDIDATE_SOURCE = "cycload-candidate"
        private val CANDIDATE_LAYERS = listOf("cycload-candidate-halo", "cycload-candidate-dot")
        private const val HERE_SOURCE = "cycload-here"
        private val HERE_LAYERS = listOf("cycload-here-halo", "cycload-here-dot")

        private const val INK = "#0a0a0a"
        private const val CASING_COLOR = "#ffffff"
        private const val EMBER = "#e7000b"
        private const val EMPTY_COLLECTION = """{"type":"FeatureCollection","features":[]}"""
        private const val INITIAL_ZOOM = 13.5
        private const val FOLLOW_ZOOM = 16.5
        private const val FOLLOW_ANIMATION_MS = 900
        private const val FIT_PADDING_PX = 120
    }
}
