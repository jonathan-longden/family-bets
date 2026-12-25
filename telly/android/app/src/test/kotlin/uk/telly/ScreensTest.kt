package uk.telly

import androidx.compose.runtime.Composable
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import uk.telly.core.Channel
import uk.telly.ui.LibraryScreen
import uk.telly.ui.LoginScreen
import uk.telly.ui.SettingsPanel
import uk.telly.ui.UpdateState
import uk.telly.core.AppRelease
import uk.telly.ui.TellyTheme

/** Draws the main screens on a phone and on a television, so a change can be looked at. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ScreensTest {

    private val channels = listOf(
        "Midnight Movies" to "Movies", "Reel Classics" to "Movies", "Popcorn One" to "Movies",
        "Harbour Lights" to "Series", "Box Set Central" to "Series", "Sunday League TV" to "Sports",
        "Trackside" to "Sports", "The Local News (720p)" to "News", "Weather Now" to "News",
        "Paper Tigers" to "Kids", "Wild Mile" to "Documentary", "Garden Hour" to "Lifestyle", "Hymns Live" to "Religious"
    ).mapIndexed { i, (name, group) -> Channel("c$i", i + 1, name, "http://x/$i", "", group, "") }

    private fun shoot(name: String, content: @Composable () -> Unit) =
        captureRoboImage("build/screens/$name.png") { TellyTheme { content() } }

    @Composable private fun Library() = LibraryScreen(channels, setOf("c3", "c10"), null, null, null, {}, {}) {}

    @Test @Config(sdk = [34], qualifiers = "w411dp-h800dp-xhdpi") fun phoneHome() = shoot("phone-home") { Library() }

    @Test @Config(sdk = [34], qualifiers = "w411dp-h800dp-xhdpi") fun phoneList() =
        shoot("phone-list") { ChannelsScreen(channels, setOf("c3"), channels[1], null, {}, {}) }

    @Test @Config(sdk = [34], qualifiers = "w411dp-h800dp-xhdpi") fun phoneLogin() =
        shoot("phone-login") { LoginScreen("telly.example", "", false, null, null, false, { _, _, _ -> }, { _, _ -> }, {}) }

    @Test @Config(sdk = [34], qualifiers = "w411dp-h800dp-xhdpi") fun phoneSettings() = shoot("phone-settings") {
        SettingsPanel("1.12", UpdateState.Ready(AppRelease(13, "Fixes the back button.", "", 0)), {}, {}, null, {})
    }

    @Test @Config(sdk = [34], qualifiers = "w960dp-h540dp-land-xhdpi") fun tvHome() = shoot("tv-home") { Library() }

    @Test @Config(sdk = [34], qualifiers = "w780dp-h360dp-land-xxhdpi") fun phoneSideways() = shoot("phone-sideways") { Library() }
}
