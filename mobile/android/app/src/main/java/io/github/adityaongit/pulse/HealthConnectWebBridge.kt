package io.github.adityaongit.pulse

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.BodyWaterMassRecord
import androidx.health.connect.client.records.BoneMassRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.LeanBodyMassRecord
import androidx.health.connect.client.records.PowerRecord
import androidx.health.connect.client.records.SpeedRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Origin-scoped WebMessageListener bridge exposing Health Connect management inside the Pulse web app
 * (only for the configured server origin and main frame).
 */
object HealthConnectWebBridge {
    const val OBJECT_NAME = "PulseHealthConnect"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val permissions = setOf(
        HealthPermission.getReadPermission(BloodPressureRecord::class),
        HealthPermission.getReadPermission(LeanBodyMassRecord::class),
        HealthPermission.getReadPermission(BoneMassRecord::class),
        HealthPermission.getReadPermission(BodyWaterMassRecord::class),
        HealthPermission.getReadPermission(ExerciseSessionRecord::class),
        HealthPermission.getReadPermission(PowerRecord::class),
        HealthPermission.getReadPermission(SpeedRecord::class),
        HealthPermission.getReadPermission(StepsRecord::class),
        HealthPermission.getReadPermission(WeightRecord::class),
    )

    @Volatile
    private var pendingPermId: String? = null

    @Volatile
    private var pendingPermReply: JavaScriptReplyProxy? = null

    fun onPermissionResult(granted: Set<String>) {
        val id = pendingPermId ?: return
        val reply = pendingPermReply ?: return
        pendingPermId = null
        pendingPermReply = null
        val resp = JSONObject()
            .put("id", id)
            .put("ok", true)
            .put(
                "data",
                JSONObject()
                    .put("granted", granted.containsAll(permissions))
                    .put("count", granted.size)
                    .put("required", permissions.size),
            )
        reply.postMessage(resp.toString())
    }

    fun attach(
        activity: ComponentActivity,
        webView: WebView,
        serverOrigin: String,
        permLauncher: ActivityResultLauncher<Set<String>>,
    ) {
        val normalizedOrigin = Uri.parse(serverOrigin).let { "${it.scheme}://${it.authority}" }
        WebViewCompat.addWebMessageListener(
            webView,
            OBJECT_NAME,
            setOf(normalizedOrigin),
        ) { _, message, sourceOrigin, isMainFrame, replyProxy ->
            if (!isMainFrame) return@addWebMessageListener
            val originStr = sourceOrigin.toString().trimEnd('/')
            if (!originStr.equals(normalizedOrigin.trimEnd('/'), ignoreCase = true)) return@addWebMessageListener
            val raw = message.data ?: return@addWebMessageListener
            handleMessage(activity, normalizedOrigin, permLauncher, raw, replyProxy)
        }
    }

    private fun handleMessage(
        activity: ComponentActivity,
        serverOrigin: String,
        permLauncher: ActivityResultLauncher<Set<String>>,
        raw: String,
        replyProxy: JavaScriptReplyProxy,
    ) {
        val req = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return
        }
        val id = req.optString("id")
        val action = req.optString("action")
        val payload = req.optJSONObject("payload") ?: JSONObject()

        fun replyOk(data: JSONObject) {
            activity.runOnUiThread {
                replyProxy.postMessage(JSONObject().put("id", id).put("ok", true).put("data", data).toString())
            }
        }

        fun replyErr(error: String) {
            activity.runOnUiThread {
                replyProxy.postMessage(JSONObject().put("id", id).put("ok", false).put("error", error).toString())
            }
        }

        when (action) {
            "getStatus" -> {
                scope.launch {
                    val prefs = activity.getSharedPreferences(HealthConnectSyncWorker.PREFS, Context.MODE_PRIVATE)
                    val available = HealthConnectClient.getSdkStatus(activity) == HealthConnectClient.SDK_AVAILABLE
                    var grantedCount = 0
                    if (available) {
                        try {
                            val client = HealthConnectClient.getOrCreate(activity)
                            val granted = client.permissionController.getGrantedPermissions()
                            grantedCount = permissions.count { it in granted }
                        } catch (_: Exception) {
                            grantedCount = 0
                        }
                    }
                    replyOk(
                        JSONObject()
                            .put("available", available)
                            .put("configured", !prefs.getString(HealthConnectSyncWorker.KEY_API_TOKEN, null).isNullOrBlank())
                            .put("serverUrl", prefs.getString(HealthConnectSyncWorker.KEY_SERVER_URL, serverOrigin) ?: serverOrigin)
                            .put("lastSyncMs", prefs.getLong(HealthConnectSyncWorker.KEY_LAST_SYNC_MS, 0L))
                            .put("grantedCount", grantedCount)
                            .put("requiredCount", permissions.size)
                            .put("allGranted", grantedCount >= permissions.size),
                    )
                }
            }

            "configure" -> {
                val url = payload.optString("serverUrl").ifBlank { serverOrigin }.trimEnd('/')
                val token = payload.optString("apiToken").trim()
                if (token.isBlank()) {
                    replyErr("API token is required")
                    return
                }
                val prefs = activity.getSharedPreferences(HealthConnectSyncWorker.PREFS, Context.MODE_PRIVATE)
                prefs.edit()
                    .putString(HealthConnectSyncWorker.KEY_SERVER_URL, url)
                    .putString(HealthConnectSyncWorker.KEY_API_TOKEN, token)
                    .apply()
                HealthConnectSyncWorker.schedule(activity)
                replyOk(JSONObject().put("ok", true))
            }

            "requestPermissions" -> {
                if (HealthConnectClient.getSdkStatus(activity) != HealthConnectClient.SDK_AVAILABLE) {
                    replyErr("Health Connect is not available on this device")
                    return
                }
                pendingPermId = id
                pendingPermReply = replyProxy
                activity.runOnUiThread {
                    try {
                        permLauncher.launch(permissions)
                    } catch (e: Exception) {
                        pendingPermId = null
                        pendingPermReply = null
                        replyErr(e.message ?: "Failed to open Health Connect permissions")
                    }
                }
            }

            "syncNow" -> {
                val lookback = payload.optLong("lookbackDays", 180L).coerceIn(1L, 3650L)
                scope.launch {
                    try {
                        val res = HealthConnectSyncWorker.syncOnceDetailed(activity, lookback)
                        if (res.ok) {
                            val prefs = activity.getSharedPreferences(HealthConnectSyncWorker.PREFS, Context.MODE_PRIVATE)
                            replyOk(
                                JSONObject()
                                    .put("ok", true)
                                    .put("bpCount", res.bpCount)
                                    .put("bcCount", res.bcCount)
                                    .put("exCount", res.exCount)
                                    .put("httpCode", res.httpCode)
                                    .put("lastSyncMs", prefs.getLong(HealthConnectSyncWorker.KEY_LAST_SYNC_MS, 0L)),
                            )
                        } else {
                            replyErr(res.error ?: "Sync failed. Check token, Health Connect permissions, and network.")
                        }
                    } catch (e: Exception) {
                        replyErr(e.message ?: e.javaClass.simpleName)
                    }
                }
            }

            "openSettings" -> {
                activity.runOnUiThread {
                    try {
                        activity.startActivity(Intent(HealthConnectClient.ACTION_HEALTH_CONNECT_SETTINGS))
                        replyOk(JSONObject().put("ok", true))
                    } catch (_: Exception) {
                        try {
                            activity.startActivity(
                                Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.apps.healthdata")),
                            )
                            replyOk(JSONObject().put("ok", true))
                        } catch (e: Exception) {
                            replyErr(e.message ?: "Unable to open Health Connect settings")
                        }
                    }
                }
            }

            else -> replyErr("Unknown action: $action")
        }
    }
}
