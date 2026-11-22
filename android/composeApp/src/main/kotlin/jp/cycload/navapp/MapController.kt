package jp.cycload.navapp

import jp.cycload.navcore.DIFFICULTY_LEVELS
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.ReportGeoJson
import jp.cycload.navcore.RoadReport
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
 * Owns the MapLibre overlays: the community reports, the route line, the
 * destination dot, the long-press candidate and the rider's own dot.
 *
 * It stores the desired state instead of pushing straight at the map, because a
 * `MapView` has no style for its first frames and every source/layer call on a
 * missing style is a silent no-op — which is how a preview line ends up blank
 * until the user happens to pan. Everything is re-applied on each style load.
 *
 * Colours: the route is ink `#0a0a0a` over a white casing (the rider's own
 * drawing), the destination dot is the brand ember, and each report level keeps
 * the web app's difficulty colour (`src/lib/difficulty.js`), because that colour
 * encodes information, not brand. The selected report gets a wider, translucent
 * copy of its own line rather than a highlight colour of its own: a sixth colour
 * on a five-colour scale would read as a sixth difficulty.
 */
class MapController {
    private var map: MapLibreMap? = null
    private var style: Style? = null
    private var routePoints: List<GeoPoint> = emptyList()
    private var destination: GeoPoint? = null
    private var candidate: GeoPoint? = null
    private var here: GeoPoint? = null
    private var reports: List<RoadReport> = emptyList()
    private var selectedReport: RoadReport? = null
    private var onRouteBlocking: List<RoadReport> = emptyList()

    var onLongPress: ((GeoPoint) -> Unit)? = null
    /** A tap that hit a report, by id; `null` means the tap hit the map itself. */
    var onReportTap: ((String?) -> Unit)? = null
    var onCameraIdle: (() -> Unit)? = null

    fun attach(mapView: MapView, onReady: () -> Unit = {}) {
        mapView.getMapAsync { map ->
            this.map = map
            map.addOnMapLongClickListener { latLng ->
                onLongPress?.invoke(GeoPoint(latLng.latitude, latLng.longitude))
                true
            }
            map.addOnMapClickListener { latLng ->
                val screen = map.projection.toScreenLocation(latLng)
                val feature = map.queryRenderedFeatures(screen, *REPORT_LAYER_IDS).firstOrNull()
                onReportTap?.invoke(feature?.getStringProperty("id"))
                true
            }
            map.addOnCameraIdleListener { onCameraIdle?.invoke() }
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

    fun setReports(list: List<RoadReport>) {
        reports = list
        applyReports()
    }

    /**
     * §5.5: the reports that stayed on the line, highlighted so the rider can see
     * where 「避けきれませんでした」 refers to. The halo is the report's own
     * difficulty colour at low opacity rather than a highlight colour of its own:
     * a sixth colour on a five-colour scale would read as a sixth difficulty.
     */
    fun setReportsOnRoute(blocking: List<RoadReport>) {
        onRouteBlocking = blocking
        applyOnRoute()
    }

    fun setSelectedReport(report: RoadReport?) {
        selectedReport = report
        applySelection()
    }

    /** The visible rectangle, for the bbox report fetch. */
    fun visibleBounds(): MapBounds? {
        // southWest/northEast rather than the per-coordinate getters: the two
        // corners are the documented pair, and one of them cannot be transposed
        // by accident.
        val bounds = map?.projection?.visibleRegion?.latLngBounds ?: return null
        val southWest = bounds.southWest
        val northEast = bounds.northEast
        return MapBounds(
            south = southWest.latitude,
            west = southWest.longitude,
            north = northEast.latitude,
            east = northEast.longitude,
        )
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

    private fun applyReports() {
        for (level in DIFFICULTY_LEVELS) {
            source(reportSourceId(level.value))?.setGeoJson(ReportGeoJson.featureCollection(reports, level.value))
        }
        // A refreshed page can drop the selected report (it was hidden, or the
        // viewport moved away): keep the selection only while it still exists.
        if (selectedReport != null && reports.none { it.id == selectedReport?.id }) {
            selectedReport = null
            applySelection()
        }
    }

    private fun applyOnRoute() {
        for (level in BLOCKING_LEVELS) {
            source(onRouteSourceId(level))?.setGeoJson(
                ReportGeoJson.featureCollection(onRouteBlocking.filter { it.difficulty == level }, level),
            )
        }
    }

    private fun applySelection() {
        val report = selectedReport
        source(SELECTED_SOURCE)?.setGeoJson(
            if (report == null || report.points.size < 2) {
                EMPTY_COLLECTION
            } else {
                ReportGeoJson.featureCollection(listOf(report), report.difficulty)
            },
        )
        style?.getLayer(SELECTED_LAYER)?.setProperties(
            PropertyFactory.lineColor(
                if (report == null) "transparent" else DIFFICULTY_LEVELS[report.difficulty.coerceIn(0, 4)].color,
            ),
        )
    }

    private fun ensureLayers() {
        val style = style ?: return
        // Reports first, so the rider's own route and pins paint above them
        // (the web map's measured paint order).
        for (level in DIFFICULTY_LEVELS) {
            val sourceId = reportSourceId(level.value)
            if (style.getSourceAs<GeoJsonSource>(sourceId) != null) continue
            style.addSource(GeoJsonSource(sourceId, EMPTY_COLLECTION))
            style.addLayer(
                LineLayer(reportLayerId(level.value), sourceId).withProperties(
                    PropertyFactory.lineColor(level.color),
                    PropertyFactory.lineWidth(4f),
                    PropertyFactory.lineOpacity(0.75f),
                    PropertyFactory.lineCap("round"),
                    PropertyFactory.lineJoin("round"),
                ),
            )
        }
        for (level in BLOCKING_LEVELS) {
            val sourceId = onRouteSourceId(level)
            if (style.getSourceAs<GeoJsonSource>(sourceId) != null) continue
            val color = DIFFICULTY_LEVELS[level].color
            style.addSource(GeoJsonSource(sourceId, EMPTY_COLLECTION))
            style.addLayer(
                LineLayer(onRouteLayerId(level), sourceId).withProperties(
                    PropertyFactory.lineColor(color),
                    PropertyFactory.lineWidth(14f),
                    PropertyFactory.lineOpacity(0.28f),
                    PropertyFactory.lineCap("round"),
                    PropertyFactory.lineJoin("round"),
                ),
            )
        }
        if (style.getSourceAs<GeoJsonSource>(SELECTED_SOURCE) == null) {
            style.addSource(GeoJsonSource(SELECTED_SOURCE, EMPTY_COLLECTION))
            style.addLayer(
                LineLayer(SELECTED_LAYER, SELECTED_SOURCE).withProperties(
                    PropertyFactory.lineColor("transparent"),
                    PropertyFactory.lineWidth(14f),
                    PropertyFactory.lineOpacity(0.35f),
                    PropertyFactory.lineCap("round"),
                    PropertyFactory.lineJoin("round"),
                ),
            )
        }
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
        applyReports()
        applyOnRoute()
        applySelection()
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
        private const val SELECTED_SOURCE = "cycload-report-selected"
        private const val SELECTED_LAYER = "cycload-report-selected-line"
        /** 押し歩き(3) and 通れない(4): the levels §5.5 highlights on the line. */
        private val BLOCKING_LEVELS = listOf(3, 4)

        private fun onRouteSourceId(level: Int) = "cycload-onroute-$level"
        private fun onRouteLayerId(level: Int) = "cycload-onroute-$level-line"

        private fun reportSourceId(level: Int) = "cycload-reports-$level"
        private fun reportLayerId(level: Int) = "cycload-reports-$level-line"

        private val REPORT_LAYER_IDS = DIFFICULTY_LEVELS.map { reportLayerId(it.value) }.toTypedArray()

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
