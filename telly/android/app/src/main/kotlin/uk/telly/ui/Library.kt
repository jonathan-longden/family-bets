package uk.telly.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import uk.telly.core.Channel
import uk.telly.core.Shelf
import uk.telly.core.Shelves
import java.util.Locale

private const val HOME = "Home"
private const val LIVE = "Live TV"
private const val FAVOURITES = "Favourites"
private val TABBED = listOf("Films", "Series", "Sport", "News")

/**
 * The line-up: a home screen with one channel on the stage and the rest in
 * rows, the full list, and a wall for each kind of thing. [list] draws Live TV.
 */
@Composable
fun LibraryScreen(
    channels: List<Channel>,
    favourites: Set<String>,
    resume: Channel?,
    busy: String?,
    message: String?,
    onToggleFavourite: (Channel) -> Unit,
    onPlay: (Channel) -> Unit,
    list: @Composable () -> Unit
) {
    var tab by rememberSaveable { mutableStateOf(HOME) }
    val shelves = remember(channels) { Shelves.of(channels) }
    val starred = remember(channels, favourites) { channels.filter { it.id in favourites } }
    val tabs = listOf(HOME, LIVE) + TABBED.filter { t -> shelves.any { it.title == t } } + FAVOURITES

    BackHandler(enabled = tab != HOME) { tab = HOME }

    Column(Modifier.fillMaxSize()) {
        LazyRow(contentPadding = PaddingValues(horizontal = 12.dp)) {
            items(tabs) { name -> Tab(name, name == tab) { tab = name } }
        }
        if (message != null) Notice(message, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp))
        when (tab) {
            HOME -> Home(channels, starred, shelves, resume, busy, favourites, onToggleFavourite, onPlay) { tab = it }
            LIVE -> list()
            FAVOURITES -> Wall(Shelf(FAVOURITES, starred), "Nothing here yet. Press the star on a channel to keep it here.", onPlay)
            else -> Wall(shelves.firstOrNull { it.title == tab } ?: Shelf(tab, emptyList()), "Nothing here in this playlist.", onPlay)
        }
    }
}

@Composable
private fun Tab(name: String, on: Boolean, onClick: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    Column(
        Modifier.clip(RoundedCornerShape(10.dp))
            .border(3.dp, if (focused) T.Gold else Color.Transparent, RoundedCornerShape(10.dp))
            .clickable(source, null, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp)
            .width(IntrinsicSize.Max),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(name, color = if (on) T.Gold else T.Dim, fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(5.dp))
        Box(Modifier.fillMaxWidth().height(3.dp).background(if (on) T.Gold else Color.Transparent))
    }
}

/* ------------------------------------------------------------- home -- */

@Composable
private fun Home(
    channels: List<Channel>, starred: List<Channel>, shelves: List<Shelf>, resume: Channel?, busy: String?,
    favourites: Set<String>, onToggleFavourite: (Channel) -> Unit, onPlay: (Channel) -> Unit, onOpen: (String) -> Unit
) {
    val country = Locale.getDefault().country
    val (why, star) = remember(channels, resume, starred.isEmpty()) {
        when {
            resume != null -> "Carry on watching" to resume
            starred.isNotEmpty() -> "One of your favourites" to starred.first()
            else -> "On your playlist" to
                (shelves.firstNotNullOfOrNull { s -> s.channels.firstOrNull { Shelves.logo(it, country).isNotEmpty() } }
                    ?: channels.firstOrNull())
        }
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 28.dp)) {
        if (star != null) item(key = "stage") {
            Stage(why, star, star.id in favourites, { onPlay(star) }, { onToggleFavourite(star) })
        } else item(key = "empty") {
            Body(busy ?: "Nothing loaded yet.", modifier = Modifier.padding(24.dp))
        }
        val rows = (if (starred.isEmpty()) emptyList() else listOf(Shelf(FAVOURITES, starred))) + shelves
        itemsIndexed(rows, key = { i, _ -> "row:$i" }) { _, shelf -> Row(shelf, onPlay, onOpen) }
    }
}

@Composable
private fun Stage(why: String, ch: Channel, favourite: Boolean, onPlay: () -> Unit, onStar: () -> Unit) {
    val words: @Composable (Modifier) -> Unit = { modifier ->
        Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(why, color = T.Gold, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            Text(ch.name, color = T.Txt, fontSize = 42.sp, lineHeight = 42.sp, fontWeight = FontWeight.ExtraBold,
                maxLines = 3, overflow = TextOverflow.Ellipsis)
            Body(ch.group, size = 17)
            Spacer(Modifier.height(2.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TvButton("\u25B6\uFE0E  Watch now", primary = true, onClick = onPlay)
                TvButton(if (favourite) "★" else "☆",
                    Modifier.semantics { contentDescription = if (favourite) "Remove from favourites" else "Add to favourites" },
                    onClick = onStar)
            }
        }
    }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        if (maxWidth >= 640.dp) Row(Modifier.height(300.dp), verticalAlignment = Alignment.CenterVertically) {
            words(Modifier.weight(.8f).padding(horizontal = 26.dp))
            Theatre(ch, Modifier.weight(1f).fillMaxHeight())
        } else Column {
            Theatre(ch, Modifier.fillMaxWidth().height(250.dp))
            words(Modifier.padding(horizontal = 18.dp, vertical = 16.dp))
        }
    }
}

/** The stage itself: a spotlight, the channel in it, and the curtains held back. */
@Composable
private fun Theatre(ch: Channel, modifier: Modifier) {
    Box(modifier.drawBehind { curtains() }, contentAlignment = Alignment.Center) {
        ChannelArt(ch, 34, Modifier.width(196.dp).aspectRatio(1.45f).shadow(24.dp, RoundedCornerShape(14.dp)))
    }
}

private fun DrawScope.curtains() {
    val w = size.width
    val h = size.height
    drawRect(Color(0xFF0A1536))
    drawPath(
        Path().apply { moveTo(w * .4f, 0f); lineTo(w * .6f, 0f); lineTo(w * .92f, h); lineTo(w * .08f, h); close() },
        Brush.verticalGradient(listOf(Color(0x99FFE6B8), Color(0x1FFFD48A)))
    )
    drawOval(Color(0x40FFD48A), Offset(w * .16f, h * .86f), Size(w * .68f, h * .2f))
    fun side() {
        drawPath(Path().apply {
            moveTo(0f, 0f); lineTo(w * .27f, 0f)
            cubicTo(w * .25f, h * .4f, w * .19f, h * .72f, w * .07f, h); lineTo(0f, h); close()
        }, Brush.horizontalGradient(listOf(Color(0xFF6E1220), Color(0xFFA82233)), 0f, w * .27f))
        for (i in 1..4) {
            val top = w * .27f * i / 5f
            drawPath(Path().apply {
                moveTo(top, 0f); cubicTo(top * .94f, h * .4f, top * .72f, h * .72f, top * .27f, h)
            }, if (i % 2 == 0) Color(0x80500C17) else Color(0x66D5475A), style = Stroke(4.dp.toPx()))
        }
    }
    side()
    scale(-1f, 1f) { side() }
}

@Composable
private fun Row(shelf: Shelf, onPlay: (Channel) -> Unit, onOpen: (String) -> Unit) {
    Column(Modifier.padding(top = 20.dp)) {
        Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(shelf.title, color = T.Txt, fontSize = 24.sp, fontWeight = FontWeight.Bold, maxLines = 1,
                overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Text("See all ${shelf.channels.size}", color = T.Gold, fontSize = 16.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.clip(RoundedCornerShape(10.dp)).clickable { onOpen(shelf.title) }
                    .padding(horizontal = 12.dp, vertical = 12.dp))
        }
        LazyRow(contentPadding = PaddingValues(horizontal = 18.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            items(shelf.channels.take(20), key = { it.id }) { Tile(it, Modifier.width(152.dp)) { onPlay(it) } }
        }
    }
}

@Composable
private fun Wall(shelf: Shelf, empty: String, onPlay: (Channel) -> Unit) {
    if (shelf.channels.isEmpty()) return Body(empty, modifier = Modifier.padding(24.dp))
    LazyVerticalGrid(
        GridCells.Adaptive(150.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(18.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(16.dp)
    ) { items(shelf.channels, key = { it.id }) { Tile(it, Modifier) { onPlay(it) } } }
}

/* ---------------------------------------------------------- artwork -- */

@Composable
private fun Tile(ch: Channel, modifier: Modifier, onClick: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    Column(modifier.clip(RoundedCornerShape(12.dp)).clickable(source, null, onClick = onClick)) {
        ChannelArt(ch, 28, Modifier.fillMaxWidth().aspectRatio(1.6f)
            .border(if (focused) 4.dp else 1.dp, if (focused) T.Gold else T.Line, RoundedCornerShape(12.dp)))
        Text(ch.name, color = if (focused) T.Gold else T.Txt, fontSize = 16.sp, fontWeight = FontWeight.SemiBold,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(4.dp, 8.dp, 4.dp, 4.dp))
    }
}

private val GROUNDS = listOf(
    0xFF1D3F8F to 0xFF0C1C48, 0xFF5B2A86 to 0xFF24103F, 0xFF14606B to 0xFF08282F,
    0xFF8A2340 to 0xFF3A0D1C, 0xFF2B5C3F to 0xFF0E2619, 0xFF85541A to 0xFF38210A
)

/**
 * The channel's logo on a colour of its own. Its initials stand there until
 * the logo has arrived, and stay if it never does, so no tile is ever blank.
 */
@Composable
fun ChannelArt(ch: Channel, initialsSize: Int, modifier: Modifier, corner: Dp = 12.dp, padding: Dp = 16.dp) {
    val logo = remember(ch.id) { Shelves.logo(ch, Locale.getDefault().country) }
    var loaded by remember(ch.id) { mutableStateOf(false) }
    val (from, to) = GROUNDS[Math.floorMod(ch.name.hashCode(), GROUNDS.size)]
    Box(
        modifier.clip(RoundedCornerShape(corner)).background(Brush.linearGradient(listOf(Color(from), Color(to)))),
        contentAlignment = Alignment.Center
    ) {
        if (!loaded) Text(initials(ch.name), color = Color.White, fontSize = initialsSize.sp, fontWeight = FontWeight.ExtraBold)
        if (logo.isNotEmpty()) AsyncImage(
            model = logo, contentDescription = null, contentScale = ContentScale.Fit,
            onSuccess = { loaded = true }, modifier = Modifier.fillMaxSize().padding(padding)
        )
    }
}

internal fun initials(name: String): String =
    name.split(Regex("""[^\p{L}\p{N}]+""")).filter { it.isNotBlank() }
        .take(2).joinToString("") { it.first().uppercase() }.ifEmpty { "?" }
