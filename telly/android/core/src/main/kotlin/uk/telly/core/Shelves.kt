package uk.telly.core

/** A named slice of the line-up: "Films", "News", or one of the playlist's own groups. */
data class Shelf(val title: String, val channels: List<Channel>)

/**
 * The home screen's rows, worked out from the group titles, which is all a
 * playlist says about what a channel is.
 */
object Shelves {

    private fun words(pattern: String) = Regex("""\b($pattern)\b""", RegexOption.IGNORE_CASE)

    private val KNOWN = listOf(
        "Films" to words("films?|movies?|cinema"),
        "Series" to words("series|box ?sets?|drama"),
        "Sport" to words("sports?|football|cricket|racing"),
        "News" to words("news"),
        "Kids" to words("kids|children|cartoons?|animation"),
        "Documentary" to words("documentar(y|ies)|nature|science"),
        "Entertainment" to words("entertainment|comedy|lifestyle"),
        "Music" to words("music|radio")
    )

    /** Known kinds first, then the playlist's biggest groups that none of them claimed. */
    fun of(channels: List<Channel>, extra: Int = 4): List<Shelf> {
        // By group rather than by channel: a panel has twenty thousand of one and fifty of the other.
        val groups = channels.mapTo(LinkedHashSet()) { it.group }
        val known = KNOWN
            .map { (title, test) ->
                val mine = groups.filterTo(HashSet()) { test.containsMatchIn(it) }
                Shelf(title, channels.filter { it.group in mine })
            }
            .filter { it.channels.isNotEmpty() }
        val claimed = known.flatMapTo(HashSet()) { s -> s.channels.map { it.id } }
        val rest = channels.filter { it.id !in claimed }.groupBy { it.group }
            .map { (group, list) -> Shelf(group, list) }
            .sortedByDescending { it.channels.size }.take(extra)
        return known + rest
    }

    /**
     * A logo worth asking for. Imgur does not serve the UK: every address
     * there answers with the same "not viewable in your region" picture,
     * which is worse than having none.
     */
    fun logo(channel: Channel, country: String): String =
        if (country.equals("GB", true) && Regex("""^https?://([a-z0-9-]+\.)*imgur\.com/""", RegexOption.IGNORE_CASE)
                .containsMatchIn(channel.logo)) "" else channel.logo
}
