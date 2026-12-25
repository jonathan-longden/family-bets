package uk.telly.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class UpdatesTest {
    private val files = "https://github.com/jonathan-longden/family-bets/releases/download"
    private fun release(tag: String, url: String = "$files/$tag/telly.apk", draft: Boolean = false, body: String = "\"Fixes\"") =
        """{"tag_name":"$tag","draft":$draft,"body":$body,"assets":[{"name":"telly.apk","size":123,"browser_download_url":"$url"}]}"""

    @Test fun `the highest build wins, whatever order they come in`() {
        val r = Updates.newest("[${release("telly-android-9")},${release("telly-android-12")},${release("telly-android-10")}]")
        assertEquals(AppRelease(12, "Fixes", "$files/telly-android-12/telly.apk", 123), r)
    }

    @Test fun `other releases, drafts and files from elsewhere are ignored`() {
        assertNull(Updates.newest("[${release("bets-99")},${release("telly-android-99x")},${release("telly-android-98", draft = true)}," +
            "${release("telly-android-97", url = "https://example.com/telly.apk")},{\"tag_name\":\"telly-android-96\",\"assets\":[]}]"))
        assertNull(Updates.newest("[]"))
    }

    @Test fun `a release with no notes has none`() =
        assertEquals("", Updates.newest("[${release("telly-android-3", body = "null")}]")!!.notes)
}
