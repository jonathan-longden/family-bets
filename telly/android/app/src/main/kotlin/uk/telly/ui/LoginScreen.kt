package uk.telly.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import uk.telly.core.api.DeviceAllowance

/**
 * Signing in. Two fields, one action, and enough room that it reads from a
 * sofa — the same ink, gold and glass as the rest of Telly rather than a web
 * form in a television's clothing.
 */
@Composable
fun LoginScreen(
    serverLabel: String,
    initialUsername: String,
    busy: Boolean,
    error: String?,
    /** The account is full: these are on it, and one can make way. */
    full: DeviceAllowance?,
    /** This install was taken off the account, and can be added back. */
    removed: Boolean,
    onSignIn: (username: String, password: String, removeDevice: Long?) -> Unit,
    onAddBack: (username: String, password: String) -> Unit,
    onChangeServer: () -> Unit
) {
    var username by remember { mutableStateOf(initialUsername) }
    var password by remember { mutableStateOf("") }
    val first = remember { FocusRequester() }

    LaunchedEffect(Unit) { runCatching { first.requestFocus() } }

    Column(
        Modifier
            .fillMaxSize()
            .background(T.Ink)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 48.dp, vertical = 44.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Box(Modifier.widthIn(max = 640.dp)) {
            Column {
                Eyebrow("Telly")
                Spacer(Modifier.height(14.dp))
                Title("Sign in")
                Spacer(Modifier.height(10.dp))
                Body(serverLabel, T.Faint, 14)

                Spacer(Modifier.height(36.dp))
                TvField(
                    label = "Username",
                    value = username,
                    onValueChange = { username = it },
                    hint = "your account name",
                    modifier = Modifier.focusRequester(first)
                )
                Spacer(Modifier.height(22.dp))
                TvField(
                    label = "Password",
                    value = password,
                    onValueChange = { password = it },
                    password = true,
                    imeAction = ImeAction.Done
                )

                if (full != null) {
                    Spacer(Modifier.height(24.dp))
                    Title("All ${full.maxDevices} devices are in use", 22)
                    Spacer(Modifier.height(8.dp))
                    Body(
                        if (full.devices.size > full.maxDevices)
                            "This account has ${full.devices.size} devices registered. Remove them one at a time until this one fits."
                        else "Choose one to remove, and this device takes its place. The one you remove is signed out."
                    )
                    Spacer(Modifier.height(12.dp))
                    DeviceRows(full.devices, busy) { onSignIn(username.trim(), password, it.id) }
                } else if (error != null) {
                    Spacer(Modifier.height(24.dp))
                    Notice(error)
                }

                Spacer(Modifier.height(32.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    TvButton(
                        label = "Sign in",
                        primary = true,
                        busy = busy,
                        enabled = username.isNotBlank() && password.isNotBlank(),
                        onClick = { onSignIn(username.trim(), password, null) }
                    )
                    if (removed) TvButton(
                        label = "Add this device again",
                        enabled = !busy && username.isNotBlank() && password.isNotBlank(),
                        onClick = { onAddBack(username.trim(), password) }
                    )
                    TvButton(label = "Change server", onClick = onChangeServer)
                }
            }
        }
    }
}
