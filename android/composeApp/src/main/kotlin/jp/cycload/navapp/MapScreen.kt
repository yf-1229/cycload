package jp.cycload.navapp

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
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
import jp.cycload.navcore.PersonalAvoid
import jp.cycload.navcore.RoadReport
import jp.cycload.navcore.RouteReportSummary
import jp.cycload.navcore.difficultyInfo
import jp.cycload.navcore.formatDistance
import jp.cycload.navcore.pathDistanceMeters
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
    paused: Boolean,
    guidanceStale: Boolean,
    selectedReport: RoadReport?,
    routeSummary: RouteReportSummary?,
    avoidSections: List<PersonalAvoid>,
    showAvoidList: Boolean,
    onConfirmDestination: () -> Unit,
    onCancelDestination: () -> Unit,
    onStartNavigation: () -> Unit,
    onStopNavigation: () -> Unit,
    onShowWholeRoute: () -> Unit,
    onDismissArrival: () -> Unit,
    onOpenSettings: () -> Unit,
    onTogglePause: () -> Unit,
    onOpenBatterySettings: () -> Unit,
    onSelectReport: (String?) -> Unit,
    onAvoidReport: (RoadReport, Boolean) -> Unit,
    onShowAvoidList: (Boolean) -> Unit,
    onRemoveAvoid: (PersonalAvoid) -> Unit,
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
            StatusCard(
                navState = navState,
                message = message,
                voiceAvailable = voiceAvailable,
                paused = paused,
                guidanceStale = guidanceStale,
                routeSummary = routeSummary,
                onOpenSettings = onOpenSettings,
                onOpenBatterySettings = onOpenBatterySettings,
            )
            ActionCard(
                candidate = candidate,
                destination = destination,
                route = route,
                navState = navState,
                paused = paused,
                busy = busy,
                message = message,
                selectedReport = selectedReport,
                routeSummary = routeSummary,
                avoidSections = avoidSections,
                onConfirmDestination = onConfirmDestination,
                onCancelDestination = onCancelDestination,
                onStartNavigation = onStartNavigation,
                onStopNavigation = onStopNavigation,
                onShowWholeRoute = onShowWholeRoute,
                onDismissArrival = onDismissArrival,
                onTogglePause = onTogglePause,
                onSelectReport = onSelectReport,
                onAvoidReport = onAvoidReport,
                onShowAvoidList = onShowAvoidList,
            )
        }

        if (showAvoidList) {
            AvoidListDialog(
                sections = avoidSections,
                onRemove = onRemoveAvoid,
                onDismiss = { onShowAvoidList(false) },
            )
        }
    }
}

@Composable
private fun StatusCard(
    navState: NavUiState,
    message: String?,
    voiceAvailable: Boolean,
    paused: Boolean,
    guidanceStale: Boolean,
    routeSummary: RouteReportSummary?,
    onOpenSettings: () -> Unit,
    onOpenBatterySettings: () -> Unit,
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
            // §7.3: the service dying is the one thing the rider must be told
            // about immediately, because from that moment nothing is announced.
            navState.isActive && guidanceStale -> {
                Caption("案内が止まっています")
                Text(
                    text = "位置情報が30秒届いていません。端末の電池最適化でアプリが停止された可能性があります。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = Ember,
                )
                TextButton(onClick = onOpenBatterySettings, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("電池の最適化の設定を開く")
                }
            }
            notice != null -> {
                Caption("次の案内")
                Text(
                    text = notice.text,
                    style = MaterialTheme.typography.headlineSmall,
                    color = Ink,
                )
                Text(text = notice.title, style = MaterialTheme.typography.bodyMedium, color = Mid)
                if (navState.isActive && routeSummary != null && routeSummary.total > 0) {
                    // Same wording rule as the preview: say what is still on the
                    // line, never that it was avoided (§5.5).
                    Text(
                        text = "経路上の報告 ${routeSummary.total}件・うち押し歩き以上 ${routeSummary.blocking}件",
                        style = MaterialTheme.typography.bodySmall,
                        color = Mid,
                    )
                }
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
    paused: Boolean,
    busy: Boolean,
    message: String?,
    selectedReport: RoadReport?,
    routeSummary: RouteReportSummary?,
    avoidSections: List<PersonalAvoid>,
    onConfirmDestination: () -> Unit,
    onCancelDestination: () -> Unit,
    onStartNavigation: () -> Unit,
    onStopNavigation: () -> Unit,
    onShowWholeRoute: () -> Unit,
    onDismissArrival: () -> Unit,
    onTogglePause: () -> Unit,
    onSelectReport: (String?) -> Unit,
    onAvoidReport: (RoadReport, Boolean) -> Unit,
    onShowAvoidList: (Boolean) -> Unit,
) {
    PaperCard {
        when {
            navState is NavUiState.Arrived -> {
                PrimaryButton(label = "閉じる", onClick = onDismissArrival)
            }

            navState.isActive -> {
                Caption(if (paused) "一時停止中" else "ナビゲーション中")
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
                        onClick = onTogglePause,
                        modifier = Modifier.heightIn(min = 48.dp).weight(1f),
                    ) {
                        Text(if (paused) "再開" else "一時停止")
                    }
                }
                OutlinedButton(
                    onClick = onStopNavigation,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                ) {
                    Text("停止")
                }
            }

            busy -> {
                Caption("経路")
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator(modifier = Modifier.width(20.dp), color = Ink, strokeWidth = 2.dp)
                    Text(text = "経路を計算しています", style = MaterialTheme.typography.bodyMedium, color = Ink)
                }
            }

            selectedReport != null -> {
                ReportCard(
                    report = selectedReport,
                    onClose = { onSelectReport(null) },
                    onAvoid = { block -> onAvoidReport(selectedReport, block) },
                )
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
                // §5.5: 「考慮した報告」 and 「経路上に残った報告」 only. Never
                // 「避けた」 — that is a counterfactual the app cannot prove.
                Text(
                    text = "考慮した報告 ${route.appliedReportIds.size}件",
                    style = MaterialTheme.typography.bodyMedium,
                    color = Mid,
                )
                if (routeSummary != null && routeSummary.total > 0) {
                    Text(
                        text = "経路上に残った報告 ${routeSummary.total}件" +
                            routeSummary.counts.joinToString("・", prefix = "（", postfix = "）") { (level, count) ->
                                "${level.label}${count}件"
                            },
                        style = MaterialTheme.typography.bodySmall,
                        color = Mid,
                    )
                    if (routeSummary.blocking > 0) {
                        // Said once, and only as what remains — the router may
                        // put the line back on the same street, so this can
                        // never become a clearance claim.
                        Text(
                            text = "避けきれませんでした。地図上で該当の線をタップすると、その道を避けるリストに登録できます。",
                            style = MaterialTheme.typography.bodySmall,
                            color = Ember,
                        )
                    }
                } else if (routeSummary == null) {
                    Text(
                        text = "読み込んだ報告と照合しています",
                        style = MaterialTheme.typography.bodySmall,
                        color = Mid,
                    )
                } else {
                    Text(
                        text = "経路上に残った報告 0件（表示範囲内の報告との照合）",
                        style = MaterialTheme.typography.bodySmall,
                        color = Mid,
                    )
                }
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

        if (avoidSections.isNotEmpty()) {
            TextButton(onClick = { onShowAvoidList(true) }, modifier = Modifier.heightIn(min = 48.dp)) {
                Text("回避リスト ${avoidSections.size}件")
            }
        }
    }
}

@Composable
private fun ReportCard(
    report: RoadReport,
    onClose: () -> Unit,
    onAvoid: (Boolean) -> Unit,
) {
    val level = difficultyInfo(report.difficulty)
    Caption(if (report.isRoad) "道路の報告" else "便利情報")
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(modifier = Modifier.size(12.dp).background(Color(android.graphics.Color.parseColor(level.color)), CircleShape))
        Text(text = level.label, style = MaterialTheme.typography.titleMedium, color = Ink)
        Text(text = level.description, style = MaterialTheme.typography.bodySmall, color = Mid)
    }
    val description = listOfNotNull(report.title?.takeIf { it.isNotBlank() }, report.description?.takeIf { it.isNotBlank() })
        .joinToString(" / ")
    if (description.isNotEmpty()) {
        Text(text = description, style = MaterialTheme.typography.bodyMedium, color = Ink)
    }
    Text(
        text = "確認 ${report.confirmationCount}件" + if (report.points.size >= 2) "・${formatDistance(pathDistanceMeters(report.points))}" else "",
        style = MaterialTheme.typography.bodySmall,
        color = Mid,
    )
    if (report.isRoad && report.points.size >= 2) {
        // §5.4: the rider's own list, on the device only.
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PrimaryButton(label = "この道を避ける", onClick = { onAvoid(false) }, modifier = Modifier.weight(1f))
            OutlinedButton(
                onClick = { onAvoid(true) },
                modifier = Modifier.heightIn(min = 48.dp).weight(1f),
            ) {
                Text("通行止めにする")
            }
        }
    }
    TextButton(onClick = onClose, modifier = Modifier.heightIn(min = 48.dp)) {
        Text("閉じる")
    }
}

@Composable
private fun AvoidListDialog(
    sections: List<PersonalAvoid>,
    onRemove: (PersonalAvoid) -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.heightIn(min = 48.dp)) { Text("閉じる") }
        },
        title = { Text("回避リスト（この端末のみ）") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = "経路の計算で避ける区間です。${sections.size}件。",
                    style = MaterialTheme.typography.bodySmall,
                    color = Mid,
                )
                for (section in sections) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = (if (section.block) "通行止め" else "避ける") + "・${section.points.size}点",
                            style = MaterialTheme.typography.bodyMedium,
                            color = Ink,
                        )
                        TextButton(onClick = { onRemove(section) }, modifier = Modifier.heightIn(min = 48.dp)) {
                            Text("解除")
                        }
                    }
                }
            }
        },
    )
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

