package uk.telly.core

import org.json.JSONArray

/** A build of the app that can be fetched and installed. */
data class AppRelease(val build: Int, val notes: String, val url: String, val size: Long)

/**
 * Finds the newest Android build among the project's GitHub releases. The
 * repository holds other things too, so only the tag the build workflow makes
 * counts, and only a file served from that repository's own releases.
 */
object Updates {
    private const val REPO = "jonathan-longden/family-bets"
    const val LIST = "https://api.github.com/repos/$REPO/releases?per_page=50"
    private const val FILES = "https://github.com/$REPO/releases/download/"
    private val TAG = Regex("""telly-android-(\d{1,9})""")

    fun newest(json: String): AppRelease? {
        val all = JSONArray(json)
        return (0 until all.length()).mapNotNull { i ->
            val r = all.getJSONObject(i)
            val build = TAG.matchEntire(r.optString("tag_name"))?.groupValues?.get(1)?.toInt() ?: return@mapNotNull null
            if (r.optBoolean("draft")) return@mapNotNull null
            val files = r.optJSONArray("assets") ?: return@mapNotNull null
            val apk = (0 until files.length()).map { files.getJSONObject(it) }.firstOrNull {
                it.optString("name").endsWith(".apk") && it.optString("browser_download_url").startsWith(FILES)
            } ?: return@mapNotNull null
            val notes = if (r.isNull("body")) "" else r.optString("body").trim()
            AppRelease(build, notes, apk.getString("browser_download_url"), apk.optLong("size"))
        }.maxByOrNull { it.build }
    }
}
