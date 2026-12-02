package jp.cycload.navapp

import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.NavRoute
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** §4.1: every preview names where the line came from. */
enum class RouteSource(val labelRes: Int) {
    APP(R.string.source_app),
    WEB(R.string.source_web),
}

/** §6.5: Idle / Preview(page) / Navigating / OffRoute / Rerouting / Arrived. */
enum class NavPhaseUi { IDLE, NAVIGATING, OFF_ROUTE, REROUTING, ARRIVED }

data class NavUiState(
    val phase: NavPhaseUi = NavPhaseUi.IDLE,
    val route: NavRoute? = null,
    val current: GeoPoint? = null,
    val bearing: Double? = null,
    val remainingMeters: Double = 0.0,
    val nextText: String? = null,
    val banner: String? = null,
    val paused: Boolean = false,
    val voiceAvailable: Boolean = true,
) {
    val active: Boolean
        get() = phase == NavPhaseUi.NAVIGATING || phase == NavPhaseUi.OFF_ROUTE || phase == NavPhaseUi.REROUTING
}

data class PreviewRoute(
    val route: NavRoute,
    val source: RouteSource,
    val waypoints: List<GeoPoint>,
)

/**
 * The single owner of the running navigation is NavService (§6.5). The
 * activity hands it one launch request and then only reads this flow; location,
 * NavCore state and the live route never live in the UI.
 */
data class LaunchRequest(
    val route: NavRoute,
    val source: RouteSource,
    val waypoints: List<GeoPoint>,
)

object NavSession {
    private val mutableState = MutableStateFlow(NavUiState())
    val state: StateFlow<NavUiState> = mutableState.asStateFlow()

    @Volatile
    private var launch: LaunchRequest? = null

    fun offer(request: LaunchRequest) {
        launch = request
    }

    fun take(): LaunchRequest? = launch.also { launch = null }

    internal fun publish(state: NavUiState) {
        mutableState.value = state
    }

    internal fun reset() {
        mutableState.value = NavUiState()
    }
}
