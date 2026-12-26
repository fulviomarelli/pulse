package io.github.adityaongit.pulse

import android.content.Context
import androidx.activity.result.ActivityResultLauncher
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.BodyWaterMassRecord
import androidx.health.connect.client.records.BoneMassRecord
import androidx.health.connect.client.records.CyclingPedalingCadenceRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.LeanBodyMassRecord
import androidx.health.connect.client.records.PowerRecord
import androidx.health.connect.client.records.SpeedRecord
import androidx.health.connect.client.records.StepsCadenceRecord
import androidx.health.connect.client.records.WeightRecord
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

@CapacitorPlugin(name = "HealthConnectSync")
class HealthConnectSyncPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var permissionLauncher: ActivityResultLauncher<Set<String>>
    private var pendingPermCall: PluginCall? = null

    private val permissions = setOf(
        HealthPermission.getReadPermission(BloodPressureRecord::class),
        HealthPermission.getReadPermission(LeanBodyMassRecord::class),
        HealthPermission.getReadPermission(BoneMassRecord::class),
        HealthPermission.getReadPermission(BodyWaterMassRecord::class),
        HealthPermission.getReadPermission(ExerciseSessionRecord::class),
        HealthPermission.getReadPermission(PowerRecord::class),
        HealthPermission.getReadPermission(SpeedRecord::class),
        HealthPermission.getReadPermission(StepsCadenceRecord::class),
        HealthPermission.getReadPermission(CyclingPedalingCadenceRecord::class),
        HealthPermission.getReadPermission(WeightRecord::class),
    )

    override fun load() {
        permissionLauncher = activity.registerForActivityResult(
            PermissionController.createRequestPermissionResultContract(),
        ) { granted ->
            val call = pendingPermCall ?: return@registerForActivityResult
            pendingPermCall = null
            call.resolve(JSObject().put("granted", granted.containsAll(permissions)).put("count", granted.size))
        }
    }

    @PluginMethod
    fun configure(call: PluginCall) {
        val serverUrl = call.getString("serverUrl")?.trimEnd('/')
        val apiToken = call.getString("apiToken")?.trim()
        if (serverUrl.isNullOrBlank() || apiToken.isNullOrBlank()) {
            call.reject("serverUrl and apiToken are required")
            return
        }
        val prefs = context.getSharedPreferences(HealthConnectSyncWorker.PREFS, Context.MODE_PRIVATE)
        prefs.edit()
            .putString(HealthConnectSyncWorker.KEY_SERVER_URL, serverUrl)
            .putString(HealthConnectSyncWorker.KEY_API_TOKEN, apiToken)
            .apply()
        HealthConnectSyncWorker.schedule(context)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        if (HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) {
            call.reject("Health Connect is not available on this device")
            return
        }
        pendingPermCall = call
        activity.runOnUiThread {
            permissionLauncher.launch(permissions)
        }
    }

    @PluginMethod
    fun syncNow(call: PluginCall) {
        val lookback = call.getInt("lookbackDays", 180) ?: 180
        scope.launch {
            try {
                val ok = HealthConnectSyncWorker.syncOnce(context, lookback.toLong())
                call.resolve(JSObject().put("ok", ok))
            } catch (e: Exception) {
                call.reject(e.message ?: e.javaClass.simpleName)
            }
        }
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val prefs = context.getSharedPreferences(HealthConnectSyncWorker.PREFS, Context.MODE_PRIVATE)
        val ret = JSObject()
            .put("available", HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE)
            .put("configured", !prefs.getString(HealthConnectSyncWorker.KEY_API_TOKEN, null).isNullOrBlank())
            .put("lastSyncMs", prefs.getLong(HealthConnectSyncWorker.KEY_LAST_SYNC_MS, 0L))
        call.resolve(ret)
    }
}
