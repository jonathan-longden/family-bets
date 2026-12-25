package uk.telly.ui

import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import kotlin.random.Random

private class Star(val at: Offset, val radius: Float, val color: Color, val glow: Float)

/**
 * Midnight: black at the top, deep blue at the bottom, and stars that thin out
 * towards the horizon. Always the same sky, worked out once for each size.
 */
fun Modifier.nightSky(): Modifier = drawWithCache {
    val sky = Brush.verticalGradient(
        0f to Color(0xFF000002), .38f to Color(0xFF030817), 1f to Color(0xFF0D2458)
    )
    val random = Random(1969)
    val count = (size.width * size.height / (54.dp.toPx() * 54.dp.toPx())).toInt().coerceIn(60, 420)
    val stars = List(count) {
        val depth = random.nextFloat() * random.nextFloat()          // more of them near the top
        val bright = random.nextFloat()
        Star(
            Offset(random.nextFloat() * size.width, depth * size.height),
            (.45f + bright * bright * 1.05f).dp.toPx(),
            (if (random.nextInt(5) == 0) Color(0xFFBFD4FF) else Color.White)
                .copy(alpha = (.25f + bright * .7f) * (1f - depth * .6f)),
            if (bright > .93f) 7.dp.toPx() else 0f
        )
    }
    onDrawBehind {
        drawRect(sky)
        for (s in stars) {
            if (s.glow > 0f) drawCircle(
                Brush.radialGradient(listOf(s.color.copy(alpha = .35f), Color.Transparent), s.at, s.glow), s.glow, s.at
            )
            drawCircle(s.color, s.radius, s.at)
        }
    }
}
