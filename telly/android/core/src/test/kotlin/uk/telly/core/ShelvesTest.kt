package uk.telly.core

import kotlin.test.*

class ShelvesTest {
    private fun ch(name: String, group: String, logo: String = "") =
        Channel("$group|$name", 1, name, "http://x/$name", logo, group, "")

    @Test fun `known kinds come first and the biggest other groups follow`() {
        val got = Shelves.of(listOf(ch("a", "Religious"), ch("b", "Religious"), ch("c", "Shop"),
            ch("d", "UK | Movies"), ch("e", "News;Public"), ch("f", "Newsagents")), extra = 1)
        assertEquals(listOf("Films", "News", "Religious"), got.map { it.title })
        assertEquals(listOf("e"), got[1].channels.map { it.name }, "a whole word, not part of one")
    }

    @Test fun `an empty playlist has no shelves`() = assertTrue(Shelves.of(emptyList()).isEmpty())

    @Test fun `imgur logos are skipped in the UK and nowhere else`() {
        val c = ch("a", "News", "https://i.imgur.com/x.png")
        assertEquals("", Shelves.logo(c, "GB"))
        assertEquals(c.logo, Shelves.logo(c, "FR"))
        val other = ch("b", "News", "https://notimgur.com/x.png")
        assertEquals(other.logo, Shelves.logo(other, "GB"))
    }
}
