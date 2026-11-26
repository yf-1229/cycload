package jp.cycload.navcore

import kotlin.math.roundToInt

// Distance spoken in guidance: rounded like a human rounds, not like a GUI.
// kotlin.text.String.format is JVM-only, so this stays arithmetic and works
// on every KMP target.
fun formatDistance(meters: Double): String {
    val clamped = if (meters < 0) 0.0 else meters
    return if (clamped >= 1000) {
        val kilometers = (clamped / 100.0).roundToInt() / 10.0
        "${kilometers}km"
    } else {
        "${clamped.roundToInt()}m"
    }
}

/**
 * One instruction's spoken Japanese, built here so the JVM tests can verify
 * the wording. GraphHopper's `locale` resources are not relied on (design
 * spec §6.2); street names are cut at 20 characters for the same reason.
 */
fun guidanceText(instruction: NavInstruction, toTurnMeters: Double, bandMeters: Double): String {
    if (instruction.sign == 4) return "目的地です"
    val position = if (bandMeters <= 15.0) "まもなく" else "${formatDistance(toTurnMeters)}先"
    val street = instruction.streetName?.takeIf { it.isNotBlank() }?.let { name -> "（${name.take(20)}）" } ?: ""
    return "$position、${turnText(instruction.sign)}$street です"
}

fun turnText(sign: Int): String = when (sign) {
    -3 -> "急左折"
    -2 -> "左折"
    -1 -> "軽く左へ"
    0 -> "直進"
    1 -> "軽く右へ"
    2 -> "右折"
    3 -> "急右折"
    5 -> "経由地点を通過"
    6 -> "環状交差点に入る"
    else -> "このまま進む"
}

/**
 * Route preview estimate, deliberately plain distance/speed. The app never
 * presents a navigation ETA (§5.5); the screen says 目安 next to this value.
 */
fun estimatedBikeSeconds(distanceMeters: Double, speedKmh: Double = 15.0): Double {
    if (speedKmh <= 0.0) return 0.0
    return distanceMeters.coerceAtLeast(0.0) / (speedKmh * 1000.0 / 3600.0)
}

fun formatEstimate(seconds: Double): String {
    val minutes = (seconds.coerceAtLeast(0.0) / 60.0).toInt()
    return when {
        minutes <= 0 -> "1分未満"
        minutes < 60 -> "${minutes}分"
        else -> "${minutes / 60}時間${minutes % 60}分"
    }
}

/**
 * TTS chunks are cut at 64 characters so a long utterance can be repeated or
 * restarted without swallowing the whole line (§6.2). Japanese brackets and
 * pauses are preferred break points; a chunk never exceeds [maxChars].
 */
fun speechChunks(text: String, maxChars: Int = 64): List<String> {
    require(maxChars >= 8) { "maxChars must be at least 8" }
    if (text.length <= maxChars) return listOf(text)
    val chunks = ArrayList<String>()
    var start = 0
    while (start < text.length) {
        var end = minOf(text.length, start + maxChars)
        if (end < text.length) {
            val breakAt = text.substring(start, end).lastIndexOfAny(charArrayOf('、', '。', ' ', '（'))
            if (breakAt >= maxChars / 2) end = start + breakAt + 1
        }
        chunks.add(text.substring(start, end))
        start = end
    }
    return chunks
}
