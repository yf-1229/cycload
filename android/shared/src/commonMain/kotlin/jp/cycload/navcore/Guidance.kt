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
