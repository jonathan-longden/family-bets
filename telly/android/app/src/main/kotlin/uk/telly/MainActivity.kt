package uk.telly

import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uk.telly.core.Catalogue
import uk.telly.core.CatalogueEntry
import uk.telly.core.Channel
import uk.telly.core.M3u
import uk.telly.core.Streams
import uk.telly.core.api.ApiException
import uk.telly.core.api.ApiFailure
import uk.telly.core.api.DeviceAllowance
import uk.telly.core.api.Environment
import uk.telly.core.api.Health
import uk.telly.ui.ConnectScreen
import uk.telly.ui.DevicesScreen
import uk.telly.ui.LoginScreen
import uk.telly.ui.SettingsScreen
import uk.telly.ui.ChannelArt
import uk.telly.ui.LibraryScreen
import uk.telly.ui.TellyTheme

private val Ink = Color(0xFF03060F)
private val Panel = Color(0xFF0E1833)
private val Line = Color(0xFF2A3D6B)
private val Txt = Color(0xFFF4F7FF)
private val Dim = Color(0xFFBCC8E0)
private val Gold = Color(0xFFFFD48A)
private val Bad = Color(0xFFFF6B78)

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        fillTheScreen()
        setContent { TellyTheme { Telly() } }
    }

    /**
     * The sky runs under everything, the camera cut-out included. The content
     * keeps clear of both by its own padding.
     */
    private fun fillTheScreen() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = android.graphics.Color.TRANSPARENT
        window.navigationBarColor = android.graphics.Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= 28) window.attributes = window.attributes.apply {
            layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        hideBars()
    }

    /** True while a channel is on, when the clock and battery go as well. */
    var watching = false
        set(value) { field = value; hideBars() }

    /**
     * Android's back and home bar is put away. A swipe in from the edge brings
     * it back for a moment.
     */
    private fun hideBars() {
        WindowCompat.getInsetsController(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            isAppearanceLightStatusBars = false
            hide(WindowInsetsCompat.Type.navigationBars())
            if (watching) hide(WindowInsetsCompat.Type.statusBars()) else show(WindowInsetsCompat.Type.statusBars())
        }
    }

    /** Android puts the bar back after a dialog or another app has been in front. */
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideBars()
    }
}

private enum class Screen { CONNECT, LOGIN, SOURCES, CHANNELS, DEVICES, SETTINGS }

@Composable
private fun Telly() {
    val ctx = LocalContext.current
    val store = remember { Storage(ctx) }
    val scope = rememberCoroutineScope()

    val serverStore = remember { ServerStore(ctx) }
    val server = remember { ServerSession(serverStore) }

    var screen by remember { mutableStateOf(Screen.SOURCES) }
    var beforeSettings by remember { mutableStateOf(Screen.SOURCES) }
    var channels by remember { mutableStateOf(listOf<Channel>()) }
    var favourites by remember { mutableStateOf(store.favourites) }
    var busy by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var current by remember { mutableStateOf<Channel?>(null) }

    // Server mode state. Direct mode carries on exactly as it did.
    var serverMode by remember { mutableStateOf(false) }
    var environment by remember { mutableStateOf<Environment?>(null) }
    var health by remember { mutableStateOf<Health?>(null) }
    var devices by remember { mutableStateOf<DeviceAllowance?>(null) }
    var full by remember { mutableStateOf<DeviceAllowance?>(null) }
    var removed by remember { mutableStateOf(false) }

    fun adopt(list: List<Channel>, source: Source, cache: String?) {
        channels = list
        store.source = source
        if (cache != null) store.cachePlaylist(cache)
        screen = Screen.CHANNELS
        message = null
        busy = null
    }

    /** Where something finishing in the background leads, without pulling anybody out of Settings. */
    fun arrive(at: Screen) { if (screen == Screen.SETTINGS) beforeSettings = at else screen = at }

    /** Turns any failure into a sentence, and a dead session into a login screen. */
    fun onApiFailure(e: Exception) {
        if (e is ApiException) {
            message = e.friendly()
            full = e.allowance
            removed = e.failure == ApiFailure.DEVICE_REMOVED
            if (e.needsSignIn) { environment = null; arrive(Screen.LOGIN) }
        } else {
            message = e.message ?: "That did not work."
        }
    }

    /** Anything that touches the network, off the main thread, with the failure kept. */
    fun load(what: String, work: suspend () -> Unit) {
        busy = what
        message = null
        full = null
        removed = false
        scope.launch {
            try { withContext(Dispatchers.IO) { work() } }
            catch (e: Exception) { onApiFailure(e) }
            finally { busy = null }
        }
    }

    /** A household's stars are on the server. A customer's channels are not, so theirs stay here. */
    suspend fun loadLibrary(env: Environment): Pair<List<Channel>, Set<String>> = withContext(Dispatchers.IO) {
        server.library(env) to
            if (env.account.customer) store.favourites
            else server.favourites().mapNotNull { it.serverId?.let { id -> "srv:" + id } }.toSet()
    }

    /** One attempt. [removeDevice] is the one chosen to make way, if any. */
    fun signIn(username: String, password: String, removeDevice: Long? = null) {
        load("Signing in…") {
            val env = server.signIn(serverStore.endpoint.orEmpty(), username, password, removeDevice)
            val (list, favs) = loadLibrary(env)
            withContext(Dispatchers.Main) {
                environment = env
                channels = list
                favourites = favs
                serverMode = true
                screen = Screen.CHANNELS
            }
        }
    }

    fun loadDevices(remove: Long? = null) {
        load("Loading your devices…") {
            if (remove != null) server.removeDevice(remove)
            val got = server.devices()
            withContext(Dispatchers.Main) { devices = got }
        }
    }

    // Reload whatever was in use last time: a server session if there is one,
    // otherwise the playlist this device was holding.
    LaunchedEffect(Unit) {
        if (serverStore.isConfigured) {
            serverMode = true
            screen = if (serverStore.hasSession) Screen.CHANNELS else Screen.LOGIN
            busy = "Reconnecting…"
            scope.launch {
                try {
                    val env = withContext(Dispatchers.IO) { server.resume() }
                    if (env == null) {
                        arrive(Screen.LOGIN)
                    } else {
                        environment = env
                        val (list, favs) = loadLibrary(env)
                        channels = list
                        favourites = favs
                        arrive(Screen.CHANNELS)
                    }
                } catch (e: Exception) {
                    onApiFailure(e)
                    arrive(Screen.LOGIN)
                } finally { busy = null }
            }
            return@LaunchedEffect
        }

        val src = store.source
        if (src != null) {
            load("Reloading your playlist…") {
                val p = when (src) {
                    is Source.Url -> Loader.fromUrl(src.url)
                    is Source.Xc -> Loader.fromXtream(src.host, src.user, src.pass) {}
                    is Source.File -> {
                        val text = store.cachedPlaylist()
                            ?: throw Loader.Failed("That file is no longer stored — please pick it again.")
                        Loader.fromText(text)
                    }
                }
                withContext(Dispatchers.Main) {
                    channels = p.channels
                    current = p.channels.firstOrNull { it.id == store.lastChannelId }
                    arrive(Screen.CHANNELS)
                }
            }
        }
    }

    BackHandler(enabled = screen == Screen.DEVICES) { message = null; screen = Screen.SETTINGS }
    BackHandler(enabled = screen == Screen.SETTINGS) { screen = beforeSettings }

    Surface(color = Color.Transparent, contentColor = Txt, modifier = Modifier.fillMaxSize()) {
        val across = Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical))) {
            TopBar(
                onSources = {
                    if (serverMode) {
                        // Signing out is the server-mode equivalent of changing playlist.
                        scope.launch {
                            withContext(Dispatchers.IO) { runCatching { server.signOut() } }
                            environment = null; channels = emptyList(); favourites = emptySet()
                            current = null; message = null; screen = Screen.LOGIN
                        }
                    } else screen = Screen.SOURCES
                },
                onSettings = if (screen != Screen.SETTINGS && screen != Screen.DEVICES) {
                    { beforeSettings = screen; screen = Screen.SETTINGS }
                } else null,
                showSources = screen == Screen.CHANNELS,
                label = if (serverMode) "Sign out" else "Playlist",
                subtitle = environment?.account?.displayName
            )
            // The library runs edge to edge and keeps its own words clear of the camera.
            Box(Modifier.weight(1f).then(if (screen == Screen.CHANNELS) Modifier else across)) {
                when (screen) {
                    Screen.CONNECT -> ConnectScreen(
                        initialEndpoint = serverStore.endpoint ?: "",
                        busy = busy != null,
                        error = message,
                        health = health,
                        canUseDirect = true,
                        onTest = { endpoint ->
                            health = null
                            load("Looking for the server…") {
                                val h = server.test(endpoint)
                                withContext(Dispatchers.Main) { health = h; message = null }
                            }
                        },
                        onContinue = { endpoint ->
                            serverStore.endpoint = endpoint
                            serverMode = true
                            message = null
                            screen = Screen.LOGIN
                        },
                        onUseDirect = { serverMode = false; message = null; screen = Screen.SOURCES }
                    )

                    Screen.LOGIN -> LoginScreen(
                        serverLabel = serverStore.endpoint ?: "",
                        initialUsername = serverStore.username ?: "",
                        busy = busy != null,
                        error = message,
                        full = full,
                        removed = removed,
                        onSignIn = { username, password, removeDevice -> signIn(username, password, removeDevice) },
                        onAddBack = { username, password -> serverStore.renewDevice(); signIn(username, password) },
                        onChangeServer = { health = null; message = null; screen = Screen.CONNECT }
                    )

                    Screen.DEVICES -> DevicesScreen(
                        allowance = devices,
                        busy = busy != null,
                        error = message,
                        onRemove = { d -> loadDevices(remove = d.id) },
                        onBack = { message = null; screen = Screen.SETTINGS }
                    )

                    Screen.SETTINGS -> SettingsScreen(
                        onDevices = if (serverMode && environment != null) {
                            { devices = null; screen = Screen.DEVICES; loadDevices() }
                        } else null,
                        onBack = { screen = beforeSettings }
                    )

                    Screen.SOURCES -> SourcesScreen(
                        busy = busy,
                        message = message,
                        hasPlaylist = channels.isNotEmpty(),
                        onBack = { if (channels.isNotEmpty()) screen = Screen.CHANNELS },
                        onUrl = { url ->
                            load("Fetching playlist…") {
                                val p = Loader.fromUrl(url)
                                withContext(Dispatchers.Main) { adopt(p.channels, Source.Url(url), null) }
                            }
                        },
                        onFile = { name, text ->
                            load("Reading file…") {
                                val p = Loader.fromText(text)
                                withContext(Dispatchers.Main) { adopt(p.channels, Source.File(name), text) }
                            }
                        },
                        onXtream = { host, user, pass ->
                            load("Signing in…") {
                                val p = Loader.fromXtream(host, user, pass) {}
                                withContext(Dispatchers.Main) { adopt(p.channels, Source.Xc(host, user, pass), null) }
                            }
                        },
                        onForget = {
                            store.forget()
                            channels = emptyList(); favourites = emptySet(); current = null
                            message = "Forgotten."
                        },
                        onConnectServer = { health = null; message = null; screen = Screen.CONNECT }
                    )

                    Screen.CHANNELS -> {
                        val toggle: (Channel) -> Unit = { ch ->
                            val on = favourites.contains(ch.id)
                            favourites = if (on) favourites - ch.id else favourites + ch.id
                            val id = ch.serverId
                            if (serverMode && id != null) {
                                // Kept on the server, so it follows the person to the next screen.
                                scope.launch {
                                    try {
                                        withContext(Dispatchers.IO) {
                                            if (on) server.removeFavourite(id) else server.addFavourite(id)
                                        }
                                    } catch (e: Exception) {
                                        favourites = if (on) favourites + ch.id else favourites - ch.id
                                        onApiFailure(e)
                                    }
                                }
                            } else {
                                store.favourites = favourites
                            }
                        }
                        val play: (Channel) -> Unit = { ch ->
                            current = ch
                            store.lastChannelId = ch.id
                        }
                        LibraryScreen(
                            channels = channels,
                            favourites = favourites,
                            resume = remember(channels, current) { channels.firstOrNull { it.id == store.lastChannelId } },
                            busy = busy,
                            message = message ?: "There are no playlists on your account yet. Sign in to Telly in a web browser to add one."
                                .takeIf { busy == null && environment?.account?.customer == true && channels.isEmpty() },
                            onToggleFavourite = toggle,
                            onPlay = play
                        ) { ChannelsScreen(channels, favourites, current, busy, toggle, play) }
                    }
                }
            }
        }

        current?.let { ch ->
            PlayerScreen(
                channel = ch,
                resolveUrl = { channel ->
                    // Direct channels already carry their address. Server ones
                    // are given a ticket at the moment of playing, so nothing
                    // playable is ever stored on the device.
                    if (channel.needsTicket) server.playbackUrl(channel) else channel.url
                },
                onFailure = { e -> onApiFailure(e) },
                onClose = { current = null }
            )
        }
    }
}

@Composable
private fun TopBar(
    onSources: () -> Unit,
    onSettings: (() -> Unit)? = null,
    showSources: Boolean,
    label: String = "Playlist",
    subtitle: String? = null
) {
    Row(
        Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
            .padding(start = 18.dp, end = 6.dp, top = 10.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            Modifier.size(30.dp).clip(RoundedCornerShape(9.dp)).background(Gold),
            contentAlignment = Alignment.Center
        ) { Text("T", color = Ink, fontWeight = FontWeight.Black) }
        Spacer(Modifier.width(10.dp))
        Text(
            buildAnnotatedString {
                append("TEL")
                withStyle(SpanStyle(color = Gold)) { append("LY") }
            },
            color = Txt, fontWeight = FontWeight.Bold, letterSpacing = 3.sp
        )
        if (subtitle != null) {
            Spacer(Modifier.width(14.dp))
            Text(subtitle, color = Dim, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.weight(1f))
        if (showSources) {
            TextButton(onClick = onSources) { Text(label, color = Gold) }
        }
        if (onSettings != null) TextButton(onClick = onSettings) { Text("Settings", color = Gold) }
    }
}

/* ----------------------------- sources ----------------------------- */

@Composable
private fun SourcesScreen(
    busy: String?,
    message: String?,
    hasPlaylist: Boolean,
    onBack: () -> Unit,
    onUrl: (String) -> Unit,
    onFile: (String, String) -> Unit,
    onXtream: (String, String, String) -> Unit,
    onForget: () -> Unit,
    onConnectServer: () -> Unit
) {
    val ctx = LocalContext.current
    var tab by remember { mutableStateOf(0) }
    var url by remember { mutableStateOf("") }
    var search by remember { mutableStateOf("") }
    var host by remember { mutableStateOf("") }
    var user by remember { mutableStateOf("") }
    var pass by remember { mutableStateOf("") }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri != null) {
            val name = uri.lastPathSegment?.substringAfterLast('/') ?: "playlist.m3u"
            val text = ctx.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() }
            if (text != null) onFile(name, text)
        }
    }

    Column(Modifier.fillMaxSize().padding(20.dp)) {
        Text("Add playlist", color = Txt, fontSize = 30.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(6.dp))
        Text(
            "Pick something from the free catalogue, or bring your own. This is the " +
                "native player, so http streams and raw MPEG-TS both work — the two " +
                "things a browser refuses.",
            color = Dim, fontSize = 14.sp
        )
        Spacer(Modifier.height(18.dp))

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("Free", "M3U URL", "File", "Xtream").forEachIndexed { i, label ->
                val on = tab == i
                Box(
                    Modifier
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (on) Gold.copy(alpha = 0.16f) else Panel)
                        .border(1.dp, if (on) Gold else Line, RoundedCornerShape(12.dp))
                        .clickable { tab = i }
                        .padding(horizontal = 18.dp, vertical = 12.dp)
                ) { Text(label, color = if (on) Gold else Dim) }
            }
        }

        Spacer(Modifier.height(18.dp))

        when (tab) {
            0 -> CatalogueTab(
                query = search,
                onQuery = { search = it },
                enabled = busy == null,
                onPick = { onUrl(it.url) },
                modifier = Modifier.weight(1f)
            )
            1 -> {
                Field("Playlist URL", url, { url = it }, "https://example.com/playlist.m3u")
                Spacer(Modifier.height(14.dp))
                GoldButton("Load playlist", enabled = busy == null) { onUrl(url.trim()) }
            }
            2 -> {
                Text("A playlist saved on this device.", color = Dim, fontSize = 14.sp)
                Spacer(Modifier.height(14.dp))
                GoldButton("Choose a file", enabled = busy == null) {
                    picker.launch(arrayOf("*/*"))
                }
            }
            else -> {
                Field("Server URL", host, { host = it }, "http://example.com:8080")
                Spacer(Modifier.height(10.dp))
                Field("Username", user, { user = it }, "")
                Spacer(Modifier.height(10.dp))
                Field("Password", pass, { pass = it }, "", password = true)
                Spacer(Modifier.height(14.dp))
                GoldButton("Sign in", enabled = busy == null) { onXtream(host.trim(), user.trim(), pass) }
            }
        }

        if (busy != null) {
            Spacer(Modifier.height(18.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(color = Gold, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(10.dp))
                Text(busy, color = Dim)
            }
        }
        if (message != null) {
            Spacer(Modifier.height(18.dp))
            Box(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                    .background(Bad.copy(alpha = 0.12f)).padding(14.dp)
            ) { Text(message, color = Bad) }
        }

        // The catalogue already takes the leftover height, so a second
        // weighted spacer here would halve the list it scrolls in.
        if (tab != 0) Spacer(Modifier.weight(1f))
        Row {
            if (hasPlaylist) TextButton(onClick = onBack) { Text("Back to channels", color = Gold) }
            TextButton(onClick = onConnectServer) { Text("Connect to a server", color = Gold) }
            Spacer(Modifier.weight(1f))
            TextButton(onClick = onForget) { Text("Forget everything", color = Bad) }
        }
    }
}

/**
 * The free catalogue: a search box over [Catalogue], grouped under its own
 * headers, one tap to load. Nothing here is bundled with the app — picking a
 * row fetches that URL, exactly as typing it into the M3U field would.
 */
@Composable
private fun CatalogueTab(
    query: String,
    onQuery: (String) -> Unit,
    enabled: Boolean,
    onPick: (CatalogueEntry) -> Unit,
    modifier: Modifier = Modifier
) {
    val results = remember(query) { Catalogue.search(query) }

    Column(modifier) {
        Field("Search the catalogue", query, onQuery, "country, genre, channel…")
        Spacer(Modifier.height(6.dp))
        Text(
            if (results.isEmpty()) "Nothing matches that."
            else "${results.size} playlist" + (if (results.size == 1) "" else "s") +
                " from iptv-org, Free-TV and i.mjh.nz.",
            color = Dim, fontSize = 13.sp
        )
        Spacer(Modifier.height(12.dp))

        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            var header: String? = null
            results.forEach { entry ->
                if (entry.group != header) {
                    header = entry.group
                    val title = entry.group
                    item(key = "g:$title") {
                        Text(
                            title.uppercase(),
                            color = Dim, fontSize = 11.sp, fontWeight = FontWeight.Bold,
                            letterSpacing = 2.sp,
                            modifier = Modifier.padding(top = 10.dp, bottom = 2.dp)
                        )
                    }
                }
                item(key = entry.url) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(Panel)
                            .border(1.dp, Line, RoundedCornerShape(14.dp))
                            .clickable(enabled = enabled) { onPick(entry) }
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(entry.name, color = Txt, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                            Text(
                                entry.detail, color = Dim, fontSize = 13.sp,
                                maxLines = 1, overflow = TextOverflow.Ellipsis
                            )
                        }
                        Text("›", color = Gold, fontSize = 22.sp)
                    }
                }
            }
        }
    }
}

@Composable
private fun Field(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    hint: String,
    password: Boolean = false
) {
    Column {
        Text(label.uppercase(), color = Dim, fontSize = 11.sp, letterSpacing = 2.sp)
        Spacer(Modifier.height(6.dp))
        Box(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Panel)
                .border(1.dp, Line, RoundedCornerShape(12.dp))
                .padding(horizontal = 14.dp, vertical = 14.dp)
        ) {
            if (value.isEmpty() && hint.isNotEmpty()) Text(hint, color = Dim.copy(alpha = 0.6f))
            BasicTextField(
                value = value,
                onValueChange = onChange,
                singleLine = true,
                textStyle = androidx.compose.ui.text.TextStyle(color = Txt, fontSize = 16.sp),
                cursorBrush = androidx.compose.ui.graphics.SolidColor(Gold),
                visualTransformation = if (password) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}

@Composable
private fun GoldButton(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(14.dp),
        colors = ButtonDefaults.buttonColors(containerColor = Gold, contentColor = Ink)
    ) { Text(label, fontWeight = FontWeight.Bold) }
}

/* ----------------------------- channels ----------------------------- */

@Composable
internal fun ChannelsScreen(
    channels: List<Channel>,
    favourites: Set<String>,
    current: Channel?,
    busy: String?,
    onToggleFavourite: (Channel) -> Unit,
    onPlay: (Channel) -> Unit
) {
    var query by remember { mutableStateOf("") }
    var category by remember { mutableStateOf("All channels") }

    val groups = remember(channels) { M3u.groups(channels) }
    val shown = remember(channels, query, category, favourites) {
        channels.asSequence()
            .filter { query.isBlank() || it.key.contains(query.trim().lowercase()) }
            .filter {
                when (category) {
                    "All channels" -> true
                    "Favourites" -> favourites.contains(it.id)
                    else -> it.group == category
                }
            }
            .toList()
    }

    Column(Modifier.fillMaxSize()) {
        Box(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            Field("Search", query, { query = it }, "Search channels")
        }

        LazyRow(
            Modifier.fillMaxWidth().padding(horizontal = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(listOf("All channels", "Favourites") + groups) { name ->
                val on = category == name
                Box(
                    Modifier.clip(RoundedCornerShape(10.dp))
                        .background(if (on) Gold.copy(alpha = 0.16f) else Panel)
                        .border(1.dp, if (on) Gold else Line, RoundedCornerShape(10.dp))
                        .clickable { category = name }
                        .padding(horizontal = 16.dp, vertical = 10.dp)
                ) { Text(name, color = if (on) Gold else Dim, maxLines = 1) }
            }
        }

        Spacer(Modifier.height(8.dp))
        Text(
            if (busy != null) busy else "${shown.size} of ${channels.size} channels",
            color = Dim, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 18.dp)
        )
        Spacer(Modifier.height(6.dp))

        LazyColumn(state = rememberLazyListState(), modifier = Modifier.fillMaxSize()) {
            items(shown, key = { it.id }) { ch ->
                ChannelRow(
                    ch = ch,
                    favourite = favourites.contains(ch.id),
                    playing = current?.id == ch.id,
                    onPlay = { onPlay(ch) },
                    onToggleFavourite = { onToggleFavourite(ch) }
                )
            }
        }
    }
}

@Composable
private fun ChannelRow(
    ch: Channel,
    favourite: Boolean,
    playing: Boolean,
    onPlay: () -> Unit,
    onToggleFavourite: () -> Unit
) {
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 10.dp, vertical = 4.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(if (playing) Gold.copy(alpha = 0.12f) else Color.Transparent)
            .clickable { onPlay() }
            .padding(horizontal = 10.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            ch.number.toString().padStart(2, '0'),
            color = Dim, fontSize = 14.sp, modifier = Modifier.width(34.dp)
        )
        ChannelArt(ch, 16, Modifier.width(64.dp).height(46.dp), corner = 10.dp, padding = 6.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(
                ch.name, fontSize = 18.sp,
                color = if (playing) Gold else Txt,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
                fontWeight = FontWeight.SemiBold
            )
            Text(ch.group, color = Dim, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        TextButton(onClick = onToggleFavourite) {
            Text(if (favourite) "★" else "☆", color = if (favourite) Gold else Dim, fontSize = 20.sp)
        }
    }
}

/* ----------------------------- player ----------------------------- */

@Composable
private fun PlayerScreen(
    channel: Channel,
    resolveUrl: suspend (Channel) -> String,
    onFailure: (Exception) -> Unit,
    onClose: () -> Unit
) {
    val ctx = LocalContext.current
    DisposableEffect(Unit) {
        val activity = ctx as? MainActivity
        activity?.watching = true
        onDispose { activity?.watching = false }
    }
    BackHandler { onClose() }        // back to the channels, not out of the app
    var error by remember(channel.id) { mutableStateOf<String?>(null) }
    var buffering by remember(channel.id) { mutableStateOf(true) }
    var url by remember(channel.id) { mutableStateOf(if (channel.needsTicket) null else channel.url) }

    // A server channel needs a ticket first. It is fetched here, off the main
    // thread, and the player is not built until there is something to play.
    LaunchedEffect(channel.id) {
        if (url != null) return@LaunchedEffect
        try {
            val resolved = withContext(Dispatchers.IO) { resolveUrl(channel) }
            url = resolved
        } catch (e: Exception) {
            error = if (e is ApiException) e.friendly() else (e.message ?: "That channel could not be opened.")
            onFailure(e)
            buffering = false
        }
    }

    val target = url
    LaunchedEffect(target) {
        if (target != null) Streams.refusal(target)?.let { error = it }
    }

    val player = remember(channel.id, target) {
        if (target == null || Streams.refusal(target) != null) null
        else ExoPlayer.Builder(ctx).build().apply {
            val item = MediaItem.Builder().setUri(target).apply {
                if (Streams.isHls(target)) setMimeType(MimeTypes.APPLICATION_M3U8)
            }.build()
            setMediaItem(item)
            addListener(object : Player.Listener {
                override fun onPlayerError(e: PlaybackException) {
                    error = "${e.errorCodeName}: ${e.message ?: "the stream would not open"}"
                    buffering = false
                }
                override fun onPlaybackStateChanged(state: Int) {
                    buffering = state == Player.STATE_BUFFERING
                }
            })
            prepare()
            playWhenReady = true
        }
    }

    DisposableEffect(channel.id, target) {
        onDispose { player?.release() }
    }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        if (player != null) {
            AndroidView(
                factory = { c -> PlayerView(c).apply { this.player = player; useController = true } },
                modifier = Modifier.fillMaxSize()
            )
        }

        if (error != null) {
            Column(
                Modifier.fillMaxSize().background(Color(0xCC03060F)).padding(28.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text("This channel would not play", color = Txt, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(10.dp))
                Text(error!!, color = Dim, fontSize = 14.sp)
                Spacer(Modifier.height(20.dp))
                GoldButton("Back") { onClose() }
            }
        } else if (buffering) {
            Column(
                Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                CircularProgressIndicator(color = Gold, strokeWidth = 3.dp)
                Spacer(Modifier.height(14.dp))
                Text(channel.name, color = Txt)
            }
        }

        TextButton(
            onClick = onClose,
            modifier = Modifier.align(Alignment.TopStart).windowInsetsPadding(WindowInsets.safeDrawing).padding(10.dp)
        ) { Text("‹ Channels", color = Gold) }
    }
}
