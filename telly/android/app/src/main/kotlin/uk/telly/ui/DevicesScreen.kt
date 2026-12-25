package uk.telly.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import uk.telly.core.api.DeviceAllowance
import uk.telly.core.api.DeviceSummary

/** What is registered to the account, and a way to give a place back. */
@Composable
fun DevicesScreen(
    allowance: DeviceAllowance?,
    busy: Boolean,
    error: String?,
    onRemove: (DeviceSummary) -> Unit,
    onBack: () -> Unit
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(T.Ink)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 48.dp, vertical = 44.dp)
    ) {
        Column(Modifier.widthIn(max = 720.dp)) {
            Eyebrow("Account")
            Spacer(Modifier.height(14.dp))
            Title("Your devices")
            Spacer(Modifier.height(12.dp))
            if (allowance != null) {
                Body(
                    "${allowance.devices.size} of ${allowance.maxDevices} in use. Signing out keeps a device's " +
                        "place. Removing it signs it out and frees the place for another."
                )
                Spacer(Modifier.height(20.dp))
                DeviceRows(allowance.devices, busy, onRemove)
            } else if (busy) Body("Loading…")
            if (error != null) {
                Spacer(Modifier.height(22.dp))
                Notice(error)
            }
            Spacer(Modifier.height(28.dp))
            TvButton(label = "Back", onClick = onBack)
        }
    }
}

/** One line a device. Removing takes two presses, because it cannot be undone. */
@Composable
fun DeviceRows(devices: List<DeviceSummary>, busy: Boolean, onRemove: (DeviceSummary) -> Unit) {
    var asking by remember { mutableStateOf<Long?>(null) }
    LaunchedEffect(asking) { if (asking != null) { delay(4000); asking = null } }

    devices.forEach { d ->
        Row(
            Modifier.fillMaxWidth().padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(Modifier.weight(1f)) {
                Body(d.name, T.Txt, 17)
                Body(
                    when {
                        d.current -> "This device"
                        d.active -> "Signed in"
                        else -> "Signed out"
                    } + (d.lastSeenAt?.takeIf { it.length >= 10 && !d.current }?.let { " · last used " + it.take(10) } ?: ""),
                    T.Faint, 13
                )
            }
            if (!d.current) {
                Spacer(Modifier.width(14.dp))
                TvButton(
                    label = if (asking == d.id) "Press again" else "Remove",
                    enabled = !busy,
                    onClick = { if (asking == d.id) { asking = null; onRemove(d) } else asking = d.id }
                )
            }
        }
    }
}
