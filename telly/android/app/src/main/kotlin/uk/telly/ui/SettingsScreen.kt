package uk.telly.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import uk.telly.BuildConfig
import uk.telly.Updater
import uk.telly.core.AppRelease

sealed interface UpdateState {
    data object Checking : UpdateState
    data object Latest : UpdateState
    data class Ready(val release: AppRelease) : UpdateState
    data class Downloading(val percent: Int) : UpdateState
    data object Installing : UpdateState
    data class Trouble(val message: String) : UpdateState
}

/** Looks for a newer build as it opens, and installs it on request. */
@Composable
fun SettingsScreen(onDevices: (() -> Unit)?, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val updater = remember { Updater(ctx) }
    var state by remember { mutableStateOf<UpdateState>(UpdateState.Checking) }

    fun attempt(work: suspend () -> Unit) {
        scope.launch {
            try { work() }
            catch (e: CancellationException) { throw e }
            catch (e: Updater.Failed) { state = UpdateState.Trouble(e.message!!) }
            catch (e: Exception) { state = UpdateState.Trouble("That did not work. Check the internet connection and try again.") }
        }
    }
    fun check() {
        state = UpdateState.Checking
        attempt { state = updater.check()?.let { UpdateState.Ready(it) } ?: UpdateState.Latest }
    }
    LaunchedEffect(Unit) { if (BuildConfig.SELF_UPDATE) check() }

    SettingsPanel(
        version = BuildConfig.VERSION_NAME,
        state = state.takeIf { BuildConfig.SELF_UPDATE },
        onCheck = ::check,
        onUpdate = { release ->
            state = UpdateState.Downloading(0)
            attempt {
                val file = updater.download(release) { state = UpdateState.Downloading(it) }
                state = UpdateState.Installing
                updater.install(file)
            }
        },
        onDevices = onDevices,
        onBack = onBack
    )
}

/** [state] is null in a copy from a shop, which does its own updating. */
@Composable
fun SettingsPanel(
    version: String,
    state: UpdateState?,
    onCheck: () -> Unit,
    onUpdate: (AppRelease) -> Unit,
    onDevices: (() -> Unit)?,
    onBack: () -> Unit
) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 28.dp)
    ) {
        Column(Modifier.widthIn(max = 720.dp)) {
            Title("Settings")
            Spacer(Modifier.height(26.dp))
            Eyebrow("App updates")
            Spacer(Modifier.height(8.dp))
            Body("You have version $version.", T.Txt, 17)
            Spacer(Modifier.height(14.dp))
            when (state) {
                null -> {}
                UpdateState.Checking -> TvButton("Checking…", busy = true) {}
                UpdateState.Latest -> {
                    Notice("You're up to date.", NoticeKind.Good)
                    Spacer(Modifier.height(14.dp))
                    TvButton("Check again", onClick = onCheck)
                }
                is UpdateState.Ready -> {
                    Body("Version 1.${state.release.build} is ready.", T.Gold, 19)
                    if (state.release.notes.isNotEmpty()) Body(state.release.notes)
                    Spacer(Modifier.height(14.dp))
                    TvButton("Update now", primary = true) { onUpdate(state.release) }
                    Spacer(Modifier.height(12.dp))
                    Body("The first time, Android asks you to allow updates from Telly. If Telly closes when you " +
                        "do, open it and press Update now again.", T.Faint, 14)
                }
                is UpdateState.Downloading -> TvButton("Downloading… ${state.percent}%", busy = true) {}
                UpdateState.Installing -> TvButton("Waiting for Android…", busy = true) {}
                is UpdateState.Trouble -> {
                    Notice(state.message)
                    Spacer(Modifier.height(14.dp))
                    TvButton("Try again", onClick = onCheck)
                }
            }
            if (onDevices != null) {
                Spacer(Modifier.height(32.dp))
                Eyebrow("Account")
                Spacer(Modifier.height(14.dp))
                TvButton("Your devices", onClick = onDevices)
            }
            Spacer(Modifier.height(32.dp))
            TvButton("Back", onClick = onBack)
        }
    }
}
