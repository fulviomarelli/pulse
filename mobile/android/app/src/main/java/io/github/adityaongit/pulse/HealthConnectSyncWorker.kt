package io.github.adityaongit.pulse

import android.content.Context
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.BodyWaterMassRecord
import androidx.health.connect.client.records.BoneMassRecord
import androidx.health.connect.client.records.CyclingPedalingCadenceRecord
import androidx.health.connect.client.records.ExerciseRouteResult
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.LeanBodyMassRecord
import androidx.health.connect.client.records.PowerRecord
import androidx.health.connect.client.records.SpeedRecord
import androidx.health.connect.client.records.StepsCadenceRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.concurrent.TimeUnit

data class SyncResult(
    val ok: Boolean,
    val bpCount: Int = 0,
    val bcCount: Int = 0,
    val exCount: Int = 0,
    val httpCode: Int = 0,
    val error: String? = null,
)

class HealthConnectSyncWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        return try {
            val res = syncOnceDetailed(applicationContext)
            if (res.ok) Result.success() else Result.retry()
        } catch (e: Exception) {
            Log.e(TAG, "Health Connect sync failed: ${e.javaClass.simpleName}")
            Result.retry()
        }
    }

    companion object {
        const val TAG = "PulseHCSync"
        const val PREFS = "pulse_hc_sync"
        const val KEY_SERVER_URL = "server_url"
        const val KEY_API_TOKEN = "api_token"
        const val KEY_LAST_SYNC_MS = "last_sync_ms"
        private const val WORK_NAME = "pulse_hc_periodic_sync"

        fun schedule(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val req = PeriodicWorkRequestBuilder<HealthConnectSyncWorker>(1, TimeUnit.HOURS)
                .setConstraints(constraints)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                req,
            )
        }

        suspend fun syncOnce(context: Context, lookbackDays: Long = 30): Boolean =
            syncOnceDetailed(context, lookbackDays).ok

        private suspend inline fun <reified T : androidx.health.connect.client.records.Record> safeReadRecords(
            client: HealthConnectClient,
            filter: TimeRangeFilter,
        ): List<T> {
            return try {
                client.readRecords(ReadRecordsRequest(T::class, filter)).records
            } catch (e: SecurityException) {
                Log.w(TAG, "Skipping ${T::class.simpleName}: missing permission (${e.message})")
                emptyList()
            } catch (e: Exception) {
                Log.w(TAG, "Skipping ${T::class.simpleName}: ${e.javaClass.simpleName}")
                emptyList()
            }
        }

        suspend fun syncOnceDetailed(context: Context, lookbackDays: Long = 30): SyncResult {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val serverUrl = prefs.getString(KEY_SERVER_URL, null)?.trimEnd('/')
                ?: return SyncResult(ok = false, error = "Server URL not configured")
            val apiToken = prefs.getString(KEY_API_TOKEN, null)
                ?: return SyncResult(ok = false, error = "API token not configured")
            if (HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) {
                return SyncResult(ok = false, error = "Health Connect not available on this device")
            }

            val client = HealthConnectClient.getOrCreate(context)
            val now = Instant.now()
            val lastSync = prefs.getLong(KEY_LAST_SYNC_MS, 0L)
            val start = if (lastSync > 0L) {
                Instant.ofEpochMilli(lastSync).minus(2, ChronoUnit.DAYS)
            } else {
                now.minus(lookbackDays, ChronoUnit.DAYS)
            }
            val filter = TimeRangeFilter.between(start, now)

            val bp = readBloodPressure(client, filter)
            val bc = readBodyComposition(client, filter)
            val ex = readExercises(client, filter)

            val payload = JSONObject()
                .put("bloodPressure", bp)
                .put("bodyComposition", bc)
                .put("exercises", ex)

            val url = URL("$serverUrl/api/ingest/health-connect")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 45_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer $apiToken")
            }
            return try {
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use {
                    it.write(payload.toString())
                }
                val code = conn.responseCode
                if (code in 200..299) {
                    prefs.edit().putLong(KEY_LAST_SYNC_MS, now.toEpochMilli()).apply()
                    SyncResult(ok = true, bpCount = bp.length(), bcCount = bc.length(), exCount = ex.length(), httpCode = code)
                } else {
                    Log.w(TAG, "Ingest HTTP $code")
                    SyncResult(ok = false, bpCount = bp.length(), bcCount = bc.length(), exCount = ex.length(), httpCode = code, error = "Server returned HTTP $code")
                }
            } catch (e: Exception) {
                SyncResult(ok = false, error = e.message ?: e.javaClass.simpleName)
            } finally {
                conn.disconnect()
            }
        }

        private suspend fun readBloodPressure(client: HealthConnectClient, filter: TimeRangeFilter): JSONArray {
            val arr = JSONArray()
            for (r in safeReadRecords<BloodPressureRecord>(client, filter)) {
                arr.put(
                    JSONObject()
                        .put("measuredAt", r.time.epochSecond)
                        .put("systolic", r.systolic.inMillimetersOfMercury.toInt())
                        .put("diastolic", r.diastolic.inMillimetersOfMercury.toInt())
                        .put("position", r.bodyPosition.toString())
                        .put("arm", r.measurementLocation.toString())
                        .put("externalId", r.metadata.id),
                )
            }
            return arr
        }

        private suspend fun readBodyComposition(client: HealthConnectClient, filter: TimeRangeFilter): JSONArray {
            val arr = JSONArray()
            for (r in safeReadRecords<LeanBodyMassRecord>(client, filter)) {
                arr.put(
                    JSONObject()
                        .put("measuredAt", r.time.epochSecond)
                        .put("leanMassKg", r.mass.inKilograms)
                        .put("externalId", r.metadata.id),
                )
            }
            for (r in safeReadRecords<BoneMassRecord>(client, filter)) {
                arr.put(
                    JSONObject()
                        .put("measuredAt", r.time.epochSecond)
                        .put("boneMassKg", r.mass.inKilograms)
                        .put("externalId", r.metadata.id),
                )
            }
            val water = safeReadRecords<BodyWaterMassRecord>(client, filter)
            val weights = if (water.isNotEmpty()) safeReadRecords<WeightRecord>(client, filter) else emptyList()
            for (r in water) {
                val nearest = weights.minByOrNull { kotlin.math.abs(it.time.epochSecond - r.time.epochSecond) }
                val wKg = nearest?.takeIf { kotlin.math.abs(it.time.epochSecond - r.time.epochSecond) <= 3600 }?.weight?.inKilograms
                if (wKg != null && wKg > 0) {
                    val pct = (r.mass.inKilograms / wKg) * 100.0
                    if (pct in 1.0..100.0) {
                        arr.put(
                            JSONObject()
                                .put("measuredAt", r.time.epochSecond)
                                .put("bodyWaterPct", pct)
                                .put("externalId", r.metadata.id),
                        )
                    }
                }
            }
            return arr
        }

        private suspend fun readExercises(client: HealthConnectClient, filter: TimeRangeFilter): JSONArray {
            val arr = JSONArray()
            for (s in safeReadRecords<ExerciseSessionRecord>(client, filter)) {
                val exFilter = TimeRangeFilter.between(s.startTime, s.endTime)
                val obj = JSONObject()
                    .put("startTs", s.startTime.epochSecond)
                    .put("endTs", s.endTime.epochSecond)
                    .put("type", s.exerciseType.toString())
                    .put("externalId", s.metadata.id)
                if (!s.title.isNullOrBlank()) obj.put("name", s.title)

                val routeResult = s.exerciseRouteResult
                if (routeResult is ExerciseRouteResult.Data) {
                    val route = JSONArray()
                    for (pt in routeResult.exerciseRoute.route) {
                        route.put(
                            JSONObject()
                                .put("ts", pt.time.epochSecond)
                                .put("lat", pt.latitude)
                                .put("lng", pt.longitude)
                                .put("altM", pt.altitude?.inMeters),
                        )
                    }
                    obj.put("route", route)
                }

                if (s.laps.isNotEmpty()) {
                    val laps = JSONArray()
                    for (lap in s.laps) {
                        laps.put(
                            JSONObject()
                                .put("startTs", lap.startTime.epochSecond)
                                .put("endTs", lap.endTime.epochSecond)
                                .put("lengthM", lap.length?.inMeters),
                        )
                    }
                    obj.put("laps", laps)
                }

                val power = JSONArray()
                for (p in safeReadRecords<PowerRecord>(client, exFilter)) {
                    for (sample in p.samples) {
                        power.put(JSONObject().put("ts", sample.time.epochSecond).put("value", sample.power.inWatts))
                    }
                }
                if (power.length() > 0) obj.put("power", power)

                val speed = JSONArray()
                for (sp in safeReadRecords<SpeedRecord>(client, exFilter)) {
                    for (sample in sp.samples) {
                        speed.put(JSONObject().put("ts", sample.time.epochSecond).put("value", sample.speed.inMetersPerSecond))
                    }
                }
                if (speed.length() > 0) obj.put("speed", speed)

                val cadence = JSONArray()
                for (sc in safeReadRecords<StepsCadenceRecord>(client, exFilter)) {
                    for (sample in sc.samples) {
                        cadence.put(JSONObject().put("ts", sample.time.epochSecond).put("value", sample.rate))
                    }
                }
                for (cc in safeReadRecords<CyclingPedalingCadenceRecord>(client, exFilter)) {
                    for (sample in cc.samples) {
                        cadence.put(JSONObject().put("ts", sample.time.epochSecond).put("value", sample.revolutionsPerMinute))
                    }
                }
                if (cadence.length() > 0) obj.put("cadence", cadence)

                arr.put(obj)
            }
            return arr
        }
    }
}
