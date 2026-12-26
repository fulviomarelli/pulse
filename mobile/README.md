# Pulse Android App (`mobile/android`)

Capacitor shell with native **Health Connect** background sync (`HealthConnectSyncPlugin` + `HealthConnectSyncWorker`).

## What it syncs to Pulse (`POST /api/ingest/health-connect`)
- Blood pressure (`BloodPressureRecord`, multiple readings per day preserved)
- Body composition (`LeanBodyMassRecord`, `BoneMassRecord`, `BodyWaterMassRecord`)
- Workouts & telemetry (`ExerciseSessionRecord`, GPS `ExerciseRoute`, laps, `PowerRecord`, `SpeedRecord`, `StepsCadenceRecord`, `CyclingPedalingCadenceRecord`)
- Periodic background sync every **1 hour** via `WorkManager` (requires network).

## Build APK in Android Studio
1. Open `mobile/android` in **Android Studio** (JDK 17+).
2. Let Gradle sync (`compileSdk 36`, `minSdk 26`).
3. **Build › Build Bundle(s) / APK(s) › Build APK(s)**.
4. Install `app-debug.apk` (or signed release APK) on your Android phone.
5. In Pulse web Settings → **Health Connect & API tokens**, generate a Bearer token.
6. In the app, grant Health Connect permissions and configure:
   - `serverUrl`: `https://health.fulviomarelli.com`
   - `apiToken`: `pulse_...`
