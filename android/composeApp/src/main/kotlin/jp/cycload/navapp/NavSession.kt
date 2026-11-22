package jp.cycload.navapp

import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.NavNotice
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The six states of design spec §6.5. `Rerouting` exists only here: asking the
 * Worker for a new line is a network action, not a guidance decision, so
 * nav-core has no such phase — it stays OFF_ROUTE while the request is out.
 */
sealed interface NavUiState {
    data object Idle : NavUiState
    data object Preview : NavUiState
    data class Navigating(val remainingMeters: Double, val notice: NavNotice) : NavUiState
    data class OffRoute(val remainingMeters: Double, val notice: NavNotice) : NavUiState
    data class Rerouting(val remainingMeters: Double, val notice: NavNotice) : NavUiState
    data object Arrived : NavUiState
}

val NavUiState.isActive: Boolean
    get() = this is NavUiState.Navigating || this is NavUiState.OffRoute || this is NavUiState.Rerouting

/**
 * The single owner of the ride (§6.5): the foreground service writes, the UI
 * reads. Holding it in an object rather than in the service instance is what
 * makes that true — a bound-service connection would let the UI and the service
 * each keep a copy, which is the split-brain the design is avoiding.
 */
object NavSession {
    private val _state = MutableStateFlow<NavUiState>(NavUiState.Idle)
    val state: StateFlow<NavUiState> = _state.asStateFlow()

    private val _position = MutableStateFlow<GeoPoint?>(null)
    val position: StateFlow<GeoPoint?> = _position.asStateFlow()

    private val _voiceAvailable = MutableStateFlow(true)
    val voiceAvailable: StateFlow<Boolean> = _voiceAvailable.asStateFlow()

    // §6.4: a paused ride keeps guiding at a 10s cadence and stops following.
    private val _paused = MutableStateFlow(false)
    val paused: StateFlow<Boolean> = _paused.asStateFlow()

    // §7.3: the last fix the service managed to produce, so the UI can tell a
    // quiet stretch from a killed service.
    private val _lastFixAt = MutableStateFlow<Long?>(null)
    val lastFixAt: StateFlow<Long?> = _lastFixAt.asStateFlow()

    internal fun setState(value: NavUiState) {
        _state.value = value
    }

    internal fun setPosition(value: GeoPoint?) {
        _position.value = value
    }

    internal fun setVoiceAvailable(value: Boolean) {
        _voiceAvailable.value = value
    }

    internal fun setPaused(value: Boolean) {
        _paused.value = value
    }

    internal fun setLastFixAt(value: Long?) {
        _lastFixAt.value = value
    }

    internal fun reset() {
        _state.value = NavUiState.Idle
        _position.value = null
        _paused.value = false
        _lastFixAt.value = null
    }
}
