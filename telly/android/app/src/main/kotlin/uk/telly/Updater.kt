package uk.telly

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import uk.telly.core.AppRelease
import uk.telly.core.Updates
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

/**
 * Fetches a newer build and hands it to Android, which asks before installing
 * and refuses anything not signed with the same key as this copy.
 */
class Updater(context: Context) {
    class Failed(message: String) : Exception(message)

    private val ctx = context.applicationContext
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()

    /** The newest build if it is newer than this one, otherwise null. */
    suspend fun check(): AppRelease? = withContext(Dispatchers.IO) {
        http.newCall(Request.Builder().url(Updates.LIST).build()).execute().use { r ->
            if (!r.isSuccessful) throw Failed("The update service is not answering just now. Try again later.")
            Updates.newest(r.body!!.string())?.takeIf { it.build > BuildConfig.VERSION_CODE }
        }
    }

    suspend fun download(release: AppRelease, onProgress: (Int) -> Unit): File = withContext(Dispatchers.IO) {
        val file = File(ctx.cacheDir, "update.apk")
        http.newCall(Request.Builder().url(release.url).build()).execute().use { r ->
            if (!r.isSuccessful) throw Failed("The update would not download. Try again later.")
            var done = 0L
            var shown = -1
            file.outputStream().use { out ->
                r.body!!.byteStream().use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        ensureActive()
                        val n = input.read(buffer)
                        if (n < 0) break
                        out.write(buffer, 0, n)
                        done += n
                        val percent = if (release.size > 0) (done * 100 / release.size).toInt().coerceAtMost(100) else 0
                        if (percent != shown) { shown = percent; onProgress(percent) }
                    }
                }
            }
            if (release.size > 0 && done != release.size) throw Failed("The download was cut short. Try again.")
        }
        file
    }

    /** Returns only if the update did not go in: Android closes the app when it does. */
    suspend fun install(file: File) {
        val installer = ctx.packageManager.packageInstaller
        val id = withContext(Dispatchers.IO) {
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(ctx.packageName)
            installer.createSession(params).also { id ->
                installer.openSession(id).use { session ->
                    session.openWrite("telly", 0, file.length()).use { out ->
                        file.inputStream().use { it.copyTo(out) }
                        session.fsync(out)
                    }
                }
                file.delete()
            }
        }
        val problem = suspendCancellableCoroutine<String?> { waiting ->
            val action = ctx.packageName + ".UPDATE"
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(c: Context, intent: Intent) {
                    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
                    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                        @Suppress("DEPRECATION")
                        val ask = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                        if (ask != null) ctx.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        return
                    }
                    runCatching { ctx.unregisterReceiver(this) }
                    if (waiting.isActive) waiting.resume(sentence(status))
                }
            }
            ContextCompat.registerReceiver(ctx, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
            waiting.invokeOnCancellation {
                runCatching { ctx.unregisterReceiver(receiver) }
                runCatching { installer.abandonSession(id) }
            }
            // Android fills in the outcome, so the intent has to be one it may change.
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
            val reply = PendingIntent.getBroadcast(ctx, id, Intent(action).setPackage(ctx.packageName), flags)
            installer.openSession(id).use { it.commit(reply.intentSender) }
        }
        if (problem != null) throw Failed(problem)
    }

    private fun sentence(status: Int): String? = when (status) {
        PackageInstaller.STATUS_SUCCESS -> null
        PackageInstaller.STATUS_FAILURE_ABORTED -> "The update was not installed. Nothing has changed."
        PackageInstaller.STATUS_FAILURE_STORAGE -> "There is not enough room on this device for the update."
        PackageInstaller.STATUS_FAILURE_BLOCKED -> "This device does not allow Telly to install updates."
        PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INVALID ->
            "Android would not put this update over the copy you have. Remove Telly and install the new one afresh."
        else -> "The update did not install. Try again."
    }
}
