package jp.cycload.navapp

/**
 * Build-time configuration. Both values come from Gradle properties so a build
 * can point at a staging Worker or a self-hosted style without editing code:
 * `-PcycloadApiEndpoint=…` / `-PcycloadMapStyleUrl=…`.
 *
 * The endpoint default is the same Worker that serves the web app, which is
 * what `POST /api/nav/route` lives behind. The style default is the vector
 * style the web prototype already uses (`src/components/TrialMapView.jsx`);
 * OSM's own raster tiles are not permitted for app use (design spec §2), and
 * the style's attribution is shown by MapLibre's attribution control.
 */
object AppConfig {
    val apiEndpoint: String = BuildConfig.API_ENDPOINT
    val mapStyleUrl: String = BuildConfig.MAP_STYLE_URL

    val hasApiEndpoint: Boolean get() = apiEndpoint.isNotBlank()
}
