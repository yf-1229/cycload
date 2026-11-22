package jp.cycload.navapp

import android.content.Context
import java.io.File
import jp.cycload.navcore.PersonalAvoid
import jp.cycload.navcore.PersonalAvoidJson
import jp.cycload.navcore.PersonalAvoidLimits
import jp.cycload.navcore.canAddPersonalAvoid

/**
 * On-device list of roads this rider never wants to ride (design spec §5.4):
 * a JSON file in the app's own directory, no account, no sync, never sent
 * anywhere except inside a route request — and the Worker does not store it.
 *
 * The caps live in `shared` (`PersonalAvoidLimits`) because the Worker enforces
 * the same numbers; this class only refuses to write a list it knows would be
 * rejected.
 */
class PersonalAvoidStore(context: Context) {
    private val file = File(context.applicationContext.filesDir, FILE_NAME)

    fun sections(): List<PersonalAvoid> = PersonalAvoidJson.decode(readText())

    /** Returns false when the list is full or the section is unusable. */
    fun add(section: PersonalAvoid): Boolean {
        if (section.points.size < PersonalAvoidLimits.MIN_POINTS) return false
        val current = sections()
        if (!canAddPersonalAvoid(current)) return false
        // A section drawn twice (same report tapped again) must not spend two
        // slots and must not double the penalty upstream.
        if (current.any { it.points == section.points && it.block == section.block }) return false
        write(current + section)
        return true
    }

    fun remove(section: PersonalAvoid) {
        val current = sections()
        if (current.isEmpty()) return
        write(current.filterNot { it.points == section.points && it.block == section.block })
    }

    fun clear() {
        runCatching { file.delete() }
    }

    private fun readText(): String = runCatching {
        if (file.exists()) file.readText() else ""
    }.getOrDefault("")

    private fun write(sections: List<PersonalAvoid>) {
        runCatching { file.writeText(PersonalAvoidJson.encode(sections)) }
    }

    private companion object {
        const val FILE_NAME = "personal_avoid.json"
    }
}
