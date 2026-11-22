package jp.cycload.navapp

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import java.util.Locale
import jp.cycload.navcore.GeoPoint
import jp.cycload.navcore.NavRoute
import jp.cycload.navcore.formatDistance
import kotlin.math.roundToInt
import org.maplibre.android.maps.MapView

// branchead tokens, kept in step with src/styles/branchead.css: ink on paper,
// hairline borders, radii 24 for sheets. The app has no dark theme yet, so this
// is a single light scheme rather than a half-built one.
private val Ink = Color(0xFF0A0A0A)
private val Mid = Color(0xFF737373)
private val Hairline = Color(0xFFE5E5E5)
private val Paper = Color(0xFFFFFFFF)
private val Canvas = Color(0xFFF5F5F5)
private val Ember = Color(0xFFE7000B)

private val CycloadColors = lightColorScheme(
    primary = Ink,
    onPrimary = Paper,
    surface = Paper,
    onSurface = Ink,
    background = Canvas,
    onBackground = Ink,
    outline = Hairline,
    error = Ember,
)

@Composable
fun CycloadTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = CycloadColors, content = content)
}

/**
 * One screen: the map, a status card on top and the action card at the bottom
 * (design spec §8). The cards are solid paper on a hairline because they sit
 * over a busy map — the same rule the web sheets follow.
 */
@Composable
fun MapScreen(
    mapView: MapView,
    candidate: GeoPoint?,
    destination: GeoPoint?,
    route: NavRoute?,
    navState: NavUiState,
    message: String?,
    busy: Boolean,
    voiceAvailable: Boolean,
    onConfirmDestination: () -> Unit,
    onCancelDestination: () -> Unit,
    onStartNavigation: () -> Unit,
    onStopNavigation: () -> Unit,
    onShowWholeRoute: () -> Unit,
    onDismissArrival: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    Box(modifier = Modifier.fillMaxSize()) {
        AndroidView(factory = { mapView }, modifier = Modifier.fillMaxSize())

        Column(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .padding(12.dp),
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            StatusCard(navState = navState, message = message, voiceAvailable = voiceAvailable, onOpenSettings = onOpenSettings)
            ActionCard(
                candidate = candidate,
                destination = destination,
                route = route,
                navState = navState,
                busy = busy,
                message = message,
                onConfirmDestination = onConfirmDestination,
                onCancelDestination = onCancelDestination,
                onStartNavigation = onStartNavigation,
                onStopNavigation = onStopNavigation,
                onShowWholeRoute = onShowWholeRoute,
                onDismissArrival = onDismissArrival,
            )
        }
    }
}

@Composable
private fun StatusCard(
    navState: NavUiState,
    message: String?,
    voiceAvailable: Boolean,
    onOpenSettings: () -> Unit,
) {
    val notice = when (navState) {
        is NavUiState.Navigating -> navState.notice
        is NavUiState.OffRoute -> navState.notice
        is NavUiState.Rerouting -> navState.notice
        else -> null
    }
    if (notice == null && message == null && navState !is NavUiState.Arrived) return

    PaperCard {
        when {
            notice != null -> {
                Caption("次の案内")
                Text(
                    text = notice.text,
                    style = MaterialTheme.typography.headlineSmall,
                    color = Ink,
                )
                Text(text = notice.title, style = MaterialTheme.typography.bodyMedium, color = Mid)
                if (!voiceAvailable) {
                    // §6.2 / §13: no Japanese voice is a state the rider must be
                    // told about, because the screen-off case is exactly when it
                    // matters and beeps carry less information.
                    Text(
                        text = "音声なし：この端末に日本語の音声がないため、ビープと振動で案内します",
                        style = MaterialTheme.typography.bodySmall,
                        color = Ember,
                    )
                    TextButton(onClick = onOpenSettings, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text("音声合成の設定を開く")
                    }
                }
            }
            navState is NavUiState.Arrived -> {
                Caption("到着")
                Text(text = "目的地に到着しました", style = MaterialTheme.typography.headlineSmall, color = Ink)
            }
            message != null -> {
                Caption("お知らせ")
                Text(text = message, style = MaterialTheme.typography.bodyMedium, color = Ember)
            }
        }
    }
}

@Composable
private fun ActionCard(
    candidate: GeoPoint?,
    destination: GeoPoint?,
    route: NavRoute?,
    navState: NavUiState,
    busy: Boolean,
    message: String?,
    onConfirmDestination: () -> Unit,
    onCancelDestination: () -> Unit,
    onStartNavigation: () -> Unit,
    onStopNavigation: () -> Unit,
    onShowWholeRoute: () -> Unit,
    onDismissArrival: () -> Unit,
) {
    PaperCard {
        when {
            navState is NavUiState.Arrived -> {
                PrimaryButton(label = "閉じる", onClick = onDismissArrival)
            }

            navState.isActive -> {
                Caption("ナビゲーション中")
                Text(
                    text = "残り${formatDistance(remainingMeters(navState))}",
                    style = MaterialTheme.typography.titleMedium,
                    color = Ink,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = onShowWholeRoute,
                        modifier = Modifier.heightIn(min = 48.dp).weight(1f),
                    ) {
                        Text("全体表示")
                    }
                    OutlinedButton(
                        onClick = onStopNavigation,
                        modifier = Modifier.heightIn(min = 48.dp).weight(1f),
                    ) {
                        Text("停止")
                    }
                }
            }

            busy -> {
                Caption("経路")
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator(modifier = Modifier.width(20.dp), color = Ink, strokeWidth = 2.dp)
                    Text(text = "経路を計算しています", style = MaterialTheme.typography.bodyMedium, color = Ink)
                }
            }

            candidate != null && route == null -> {
                Caption("目的地")
                Text(text = "この地点へ向かいますか？", style = MaterialTheme.typography.titleMedium, color = Ink)
                Text(text = coordinates(candidate), style = MaterialTheme.typography.bodySmall, color = Mid)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = onCancelDestination,
                        modifier = Modifier.heightIn(min = 48.dp).weight(1f),
                    ) {
                        Text("やめる")
                    }
                    Button(
                        onClick = onConfirmDestination,
                        modifier = Modifier.heightIn(min = 48.dp).weight(1f),
                    ) {
                        Text("ここへ")
                    }
                }
            }

            route != null -> {
                Caption("経路のプレビュー")
                Text(
                    text = "${formatDistance(route.distanceMeters)}・目安 ${estimateMinutes(route.distanceMeters)}分（15km/h）",
                    style = MaterialTheme.typography.titleMedium,
                    color = Ink,
                )
                // §5.5: 「考慮した報告」 only. Never 「避けた」 — that is a
                // counterfactual the app cannot prove.
                Text(
                    text = "考慮した報告 ${route.appliedReportIds.size}件",
                    style = MaterialTheme.typography.bodyMedium,
                    color = Mid,
                )
                destination?.let {
                    Text(text = "目的地 ${coordinates(it)}", style = MaterialTheme.typography.bodySmall, color = Mid)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = onShowWholeRoute,
                        modifier = Modifier.heightIn(min = 48.dp).weight(1f),
                    ) {
                        Text("全体表示")
                    }
                    PrimaryButton(label = "走行開始", onClick = onStartNavigation, modifier = Modifier.weight(1.4f))
                }
            }

            else -> {
                Caption("はじめに")
                Text(
                    text = "地図を長押しして目的地を選んでください。",
                    style = MaterialTheme.typography.titleMedium,
                    color = Ink,
                )
                if (message == null) {
                    Text(
                        text = "Webのプランナーで作ったルートは「アプリでナビ」からこの画面に渡せます。",
                        style = MaterialTheme.typography.bodySmall,
                        color = Mid,
                    )
                }
            }
        }
    }
}

@Composable
private fun PaperCard(content: @Composable () -> Unit) {
    Surface(
        shape = RoundedCornerShape(24.dp),
        color = Paper,
        shadowElevation = 0.dp,
        border = BorderStroke(1.dp, Hairline),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            content()
        }
    }
}

@Composable
private fun Caption(text: String) {
    Text(text = text, style = MaterialTheme.typography.labelMedium, color = Mid)
}

@Composable
private fun PrimaryButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Button(
        onClick = onClick,
        modifier = modifier.heightIn(min = 48.dp),
        colors = ButtonDefaults.buttonColors(containerColor = Ink, contentColor = Paper),
    ) {
        Text(label)
    }
}

private fun remainingMeters(state: NavUiState): Double = when (state) {
    is NavUiState.Navigating -> state.remainingMeters
    is NavUiState.OffRoute -> state.remainingMeters
    is NavUiState.Rerouting -> state.remainingMeters
    else -> 0.0
}

/** §5.5: a plain distance/speed estimate, never a navigation ETA. */
internal fun estimateMinutes(distanceMeters: Double): Int = (distanceMeters / 1000.0 / 15.0 * 60.0).roundToInt()

internal fun coordinates(point: GeoPoint): String =
    String.format(Locale.JAPAN, "%.4f, %.4f", point.latitude, point.longitude)
