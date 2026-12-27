// PostgreSQL schema. Conventions: timestamps are unix seconds (`bigint`, `*_ts`, `*_at`), days are local
// `YYYY-MM-DD` (`date`, string mode), JSON is `jsonb`, floats are `double precision` (Postgres `real` is 4-byte).
//
// Auth tables come from better-auth (`npx auth@latest generate` for the Drizzle adapter, serial ids). Every other
// table belongs to one user: `user_id` leads its key and cascades when the account is deleted.
import { relations } from "drizzle-orm";
import { bigint, boolean, customType, foreignKey, date, doublePrecision, index, integer, jsonb, pgTable, primaryKey, serial, smallint, text, timestamp, unique } from "drizzle-orm/pg-core";

/** drizzle 0.45 has no bytea column; Buffers in and out. */
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v)),
});

// ── better-auth ──────────────────────────────────────────────────────────────

export const user = pgTable("user", {
  id: integer("id").generatedByDefaultAsIdentity().primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  username: text("username").unique(),
  displayUsername: text("display_username"),
  /** Pulse's own column, not better-auth's: `admin` opens the admin panel (/admin), as do the ADMIN_EMAILS accounts. */
  role: text("role", { enum: ["user", "admin"] }).default("user").notNull(),
  /** Pulse's own column: an admin picked this account for the coach (admin panel, Coach = chosen accounts). */
  coachAllowed: boolean("coach_allowed").default(false).notNull(),
});

export const session = pgTable(
  "session",
  {
    id: integer("id").generatedByDefaultAsIdentity().primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: integer("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_userId_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: integer("id").generatedByDefaultAsIdentity().primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: integer("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [index("account_userId_idx").on(t.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: integer("id").generatedByDefaultAsIdentity().primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

export const rateLimit = pgTable("rate_limit", {
  id: integer("id").generatedByDefaultAsIdentity().primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

export const userRelations = relations(user, ({ many }) => ({ sessions: many(session), accounts: many(account) }));
export const sessionRelations = relations(session, ({ one }) => ({ user: one(user, { fields: [session.userId], references: [user.id] }) }));
export const accountRelations = relations(account, ({ one }) => ({ user: one(user, { fields: [account.userId], references: [user.id] }) }));

// ── Per user ─────────────────────────────────────────────────────────────────

const userId = () =>
  integer("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });
const ts = (name: string) => bigint(name, { mode: "number" });
const day = (name: string) => date(name, { mode: "string" });
const real = (name: string) => doublePrecision(name);

/** The user's Google OAuth grant, and which Google account it is (from the ID token at each connect). */
export const oauthTokens = pgTable("oauth_tokens", {
  userId: userId().primaryKey(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token").notNull(),
  expiresAt: ts("expires_at").notNull(),
  scope: text("scope").notNull(),
  revokedAt: ts("revoked_at"),
  updatedAt: ts("updated_at").notNull(),
  googleEmail: text("google_email"),
  googleName: text("google_name"),
  googlePicture: text("google_picture"),
});

/** Per data type (Google type name, or "seed"). `last_error` holds status and code only, never bodies or tokens. */
export const syncState = pgTable(
  "sync_state",
  {
    userId: userId(),
    type: text("type").notNull(),
    syncedThrough: ts("synced_through"),
    backfillDaysDone: integer("backfill_days_done"),
    backfillDaysTotal: integer("backfill_days_total"),
    lastAttemptAt: ts("last_attempt_at"),
    lastSuccessAt: ts("last_success_at"),
    lastError: text("last_error"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.type] })],
);

/** Gzipped raw Google pages; insert with ON CONFLICT DO NOTHING so an unchanged re-fetch is free. Pruned by fetched_at. */
export const rawPayloads = pgTable(
  "raw_payloads",
  {
    id: serial("id").primaryKey(),
    userId: userId(),
    type: text("type").notNull(),
    rangeStart: ts("range_start").notNull(),
    rangeEnd: ts("range_end").notNull(),
    bodyHash: text("body_hash").notNull(),
    gzBody: bytea("gz_body").notNull(),
    fetchedAt: ts("fetched_at").notNull(),
  },
  (t) => [unique("raw_payloads_dedupe").on(t.userId, t.type, t.rangeStart, t.rangeEnd, t.bodyHash), index("raw_payloads_fetched_at").on(t.fetchedAt)],
);

/**
 * Band heart rate, one row per user and UTC day (`bucket` = floor(ts / 86400)): second-of-day offsets and bpm, sorted
 * by offset. UTC buckets, so a time-zone change never re-buckets stored samples. Read and merged by src/server/samples.ts.
 * `minute`: the day was compacted to one mean per minute (compactHr); a raw Fitbit day is about 37,000 samples and
 * 160 KB, a compacted one at most 1,440 and about 8 KB.
 */
export const hrDays = pgTable(
  "hr_days",
  {
    userId: userId(),
    bucket: integer("bucket").notNull(),
    offsets: integer("offsets").array().notNull(),
    values: smallint("values").array().notNull(),
    minute: boolean("minute").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bucket] })],
);

/** Steps per minute (offset = the minute start's second-of-day), same layout as hr_days. Max across sources. */
export const stepsDays = pgTable(
  "steps_days",
  {
    userId: userId(),
    bucket: integer("bucket").notNull(),
    offsets: integer("offsets").array().notNull(),
    values: integer("values").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bucket] })],
);

export const dailyMetrics = pgTable(
  "daily_metrics",
  {
    userId: userId(),
    day: day("day").notNull(),
    hrvMs: real("hrv_ms"),
    hrvDeepMs: real("hrv_deep_ms"),
    hrvEntropy: real("hrv_entropy"),
    nonRemHrBpm: real("non_rem_hr_bpm"),
    rhrBpm: real("rhr_bpm"),
    rhrMethod: text("rhr_method"),
    respBpm: real("resp_bpm"),
    nightlyTempC: real("nightly_temp_c"),
    spo2Pct: real("spo2_pct"),
    spo2LowPct: real("spo2_low_pct"),
    spo2HighPct: real("spo2_high_pct"),
    spo2SdPct: real("spo2_sd_pct"),
    vo2maxDaily: real("vo2max_daily"),
    vo2maxRun: real("vo2max_run"),
    vo2maxGeneric: real("vo2max_generic"),
    activityLevel: text("activity_level"),
    steps: integer("steps"),
    calories: real("calories"),
    weightKg: real("weight_kg"),
    bodyFatPct: real("body_fat_pct"),
    /** Google's heart-rate zones for the day: `[light, moderate, vigorous, peak]` minimum bpm, then the peak maximum. */
    hrZones: jsonb("hr_zones").$type<number[]>(),
    /** Google's all-day time in heart-rate zones, minutes: LIGHT + MODERATE, and VIGOROUS + PEAK. */
    lightModerateMin: real("light_moderate_min"),
    vigorousPeakMin: real("vigorous_peak_min"),
    /** Google's skin-temperature baseline (30-night median) and the 30-night SD of nightly − baseline, °C. */
    tempBaselineC: real("temp_baseline_c"),
    tempSdC: real("temp_sd_c"),
    rhrRangeLow: real("rhr_range_low"),
    rhrRangeHigh: real("rhr_range_high"),
    hrvRangeLow: real("hrv_range_low"),
    hrvRangeHigh: real("hrv_range_high"),
    source: text("source").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

/** `day` is the local wake day. Summary minutes are kept even when stages are missing. */
export const sleepSessions = pgTable(
  "sleep_sessions",
  {
    userId: userId(),
    id: text("id").notNull(),
    day: day("day").notNull(),
    startTs: ts("start_ts").notNull(),
    endTs: ts("end_ts").notNull(),
    isMain: boolean("is_main").notNull(),
    processed: boolean("processed").notNull(),
    stagesStatus: text("stages_status"),
    asleepMin: integer("asleep_min"),
    awakeMin: integer("awake_min"),
    deepMin: integer("deep_min"),
    lightMin: integer("light_min"),
    remMin: integer("rem_min"),
    shortAwakenings: jsonb("short_awakenings").$type<{ startTs: number; endTs: number; type: string }[]>(),
    source: text("source").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("sleep_sessions_day").on(t.userId, t.day)],
);

export const sleepSegments = pgTable(
  "sleep_segments",
  {
    userId: userId(),
    sessionId: text("session_id").notNull(),
    startTs: ts("start_ts").notNull(),
    endTs: ts("end_ts").notNull(),
    stage: text("stage", { enum: ["awake", "light", "deep", "rem"] }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.sessionId, t.startTs] }),
    foreignKey({ columns: [t.userId, t.sessionId], foreignColumns: [sleepSessions.userId, sleepSessions.id] }).onDelete("cascade"),
  ],
);

/** `day` is the local start day. `type` is the Google exercise type (e.g. RUNNING, STRENGTH_TRAINING). */
export const exercises = pgTable(
  "exercises",
  {
    userId: userId(),
    id: text("id").notNull(),
    day: day("day").notNull(),
    startTs: ts("start_ts").notNull(),
    endTs: ts("end_ts").notNull(),
    type: text("type").notNull(),
    name: text("name"),
    calories: real("calories"),
    distanceM: real("distance_m"),
    activeDurationS: integer("active_duration_s"),
    avgHrBpm: real("avg_hr_bpm"),
    steps: integer("steps"),
    azm: integer("azm"),
    zoneDurations: jsonb("zone_durations").$type<Record<string, number>>(),
    splits: jsonb("splits"),
    events: jsonb("events"),
    hcSource: text("hc_source"),
    source: text("source").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("exercises_day").on(t.userId, t.day)],
);

export const journalTags = pgTable(
  "journal_tags",
  {
    userId: userId(),
    tag: text("tag").notNull(),
    label: text("label").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    /** Hidden from the check-in sheet (More › Behaviours). Past answers stay and still count in insights. */
    hidden: boolean("hidden").notNull().default(false),
    /** Order within the tag's check-in group; ties fall back to `seq` (insertion order). */
    position: integer("position").notNull().default(0),
    seq: serial("seq").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.tag] })],
);

/** Google's daily roll-ups beyond the scored metrics, one row per local day and metric key. Shown, never scored. */
export const dailyValues = pgTable(
  "daily_values",
  {
    userId: userId(),
    day: text("day").notNull(), // a date, or 'latest' for height_cm
    key: text("key").notNull(),
    value: real("value").notNull(),
  },
  // The key index serves "every reading of one measurement" (Health › measurements, metric trends).
  (t) => [primaryKey({ columns: [t.userId, t.day, t.key] }), index("daily_values_key").on(t.userId, t.key, t.day)],
);

/** Heart-rhythm records (ECG readings, irregular rhythm notifications), one row per Google data point. */
export const healthRecords = pgTable(
  "health_records",
  {
    userId: userId(),
    id: text("id").notNull(),
    kind: text("kind", { enum: ["ecg", "irn"] }).notNull(),
    ts: ts("ts").notNull(),
    day: day("day").notNull(),
    /** ECG: classification and average bpm. IRN: alert window count. */
    data: jsonb("data").notNull(),
    /** Optional gzipped JSON ECG waveform samples when Google returns them. */
    waveformGz: bytea("waveform_gz"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("health_records_ts").on(t.userId, t.ts)],
);

/** Additional Google Health v4 intraday/summary data per local day (HRV intraday, SpO2 intraday, sleep resp, zone kcal, swim lengths, activity levels, basal energy). */
export const intradayBiometrics = pgTable(
  "intraday_biometrics",
  {
    userId: userId(),
    day: day("day").notNull(),
    type: text("type").notNull(),
    data: jsonb("data").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day, t.type] }), index("intraday_biometrics_type").on(t.userId, t.type, t.day)],
);

/** Blood pressure readings (manual, CSV, or Health Connect). Multiple readings per day are preserved. */
export const bloodPressureReadings = pgTable(
  "blood_pressure_readings",
  {
    id: serial("id").primaryKey(),
    userId: userId(),
    measuredAt: ts("measured_at").notNull(),
    day: day("day").notNull(),
    systolic: integer("systolic").notNull(),
    diastolic: integer("diastolic").notNull(),
    pulseBpm: integer("pulse_bpm"),
    position: text("position"),
    arm: text("arm"),
    notes: text("notes"),
    source: text("source").notNull(),
    externalId: text("external_id"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    unique("blood_pressure_dedupe").on(t.userId, t.measuredAt, t.systolic, t.diastolic),
    index("blood_pressure_day").on(t.userId, t.day, t.measuredAt),
  ],
);

/** Advanced body composition readings from Health Connect / smart scales. */
export const bodyCompositionReadings = pgTable(
  "body_composition_readings",
  {
    id: serial("id").primaryKey(),
    userId: userId(),
    measuredAt: ts("measured_at").notNull(),
    day: day("day").notNull(),
    leanMassKg: real("lean_mass_kg"),
    boneMassKg: real("bone_mass_kg"),
    bodyWaterPct: real("body_water_pct"),
    source: text("source").notNull(),
    externalId: text("external_id"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    unique("body_composition_dedupe").on(t.userId, t.measuredAt, t.source),
    index("body_composition_day").on(t.userId, t.day, t.measuredAt),
  ],
);

/** Routine clinical lab results for CKM (Cardiovascular-Kidney-Metabolic) Health Age profiling (arXiv:2603.27787v4). */
export const labResults = pgTable(
  "lab_results",
  {
    id: serial("id").primaryKey(),
    userId: userId(),
    day: day("day").notNull(),
    measuredAt: ts("measured_at").notNull(),
    totalCholMgDl: real("total_chol_mg_dl"),
    hdlMgDl: real("hdl_mg_dl"),
    cholHdlRatio: real("chol_hdl_ratio"),
    egfr: real("egfr"),
    fastingGlucoseMgDl: real("fasting_glucose_mg_dl"),
    fastingInsulinUiuMl: real("fasting_insulin_uiu_ml"),
    homaIr: real("homa_ir"),
    hbA1cPct: real("hba1c_pct"),
    ldlMgDl: real("ldl_mg_dl"),
    triglyceridesMgDl: real("triglycerides_mg_dl"),
    apoBMgDl: real("apo_b_mg_dl"),
    notes: text("notes"),
    source: text("source").notNull().default("manual"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("lab_results_user_day").on(t.userId, t.day, t.measuredAt)],
);

/** Non-destructive Health Connect telemetry attached to an exercise (GPS route, laps, power, speed, cadence). */
export const exerciseTelemetry = pgTable(
  "exercise_telemetry",
  {
    userId: userId(),
    exerciseId: text("exercise_id").notNull(),
    routeGz: bytea("route_gz"),
    lapsJson: jsonb("laps_json"),
    powerGz: bytea("power_gz"),
    speedGz: bytea("speed_gz"),
    cadenceGz: bytea("cadence_gz"),
    avgPowerW: real("avg_power_w"),
    maxPowerW: real("max_power_w"),
    avgSpeedMps: real("avg_speed_mps"),
    avgCadence: real("avg_cadence"),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.exerciseId] }),
    foreignKey({ columns: [t.userId, t.exerciseId], foreignColumns: [exercises.userId, exercises.id] }).onDelete("cascade"),
  ],
);

/** Per-user Bearer API tokens (SHA-256 hashed) for Android Health Connect sync and personal ingest. */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: serial("id").primaryKey(),
    userId: userId(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    tokenPrefix: text("token_prefix").notNull(),
    lastUsedAt: ts("last_used_at"),
    createdAt: ts("created_at").notNull(),
    revokedAt: ts("revoked_at"),
  },
  (t) => [index("api_tokens_user").on(t.userId)],
);

/** Home's My Dashboard as the user chose it: the metric keys shown, in `position` order. No rows means the default list. */
export const dashboardMetrics = pgTable(
  "dashboard_metrics",
  {
    userId: userId(),
    key: text("key").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

export const journalEntries = pgTable(
  "journal_entries",
  {
    userId: userId(),
    day: day("day").notNull(),
    tag: text("tag").notNull(),
    value: integer("value").notNull(),
    /** The follow-up answer for a "yes" (src/lib/behaviors.ts): minutes after midnight or a count. Null when not asked or skipped. */
    detail: integer("detail"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day, t.tag] })],
);

/** The journal's free-text note for a day (journal-daily-questions-notes). No row means no note. */
export const journalNotes = pgTable(
  "journal_notes",
  {
    userId: userId(),
    day: day("day").notNull(),
    text: text("text").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

/** Days whose HR or steps changed; stage 1 of the pipeline recomputes them, then clears the row. */
export const intradayDirty = pgTable(
  "intraday_dirty",
  {
    userId: userId(),
    day: day("day").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

/** One row per day. Stage-1 columns (intraday) and stage-2 columns (folds) are written separately. */
export const dailyScores = pgTable(
  "daily_scores",
  {
    userId: userId(),
    day: day("day").notNull(),
    scoringVersion: integer("scoring_version").notNull(),
    // Stage 1
    strain: jsonb("strain"),
    activities: jsonb("activities"),
    sessionRhrBpm: real("session_rhr_bpm"),
    // Stage 2
    recovery: jsonb("recovery"),
    sleep: jsonb("sleep"),
    trainingLoad: jsonb("training_load"),
    strainTarget: jsonb("strain_target"),
    sleepPlanner: jsonb("sleep_planner"),
    energyBank: jsonb("energy_bank"),
    stress: jsonb("stress"),
    healthMonitor: jsonb("health_monitor"),
    healthspan: jsonb("healthspan"),
    fitness: jsonb("fitness"),
    journalImpact: jsonb("journal_impact"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

/**
 * Stage 2's fold state after `day` (src/server/pipeline/stage2.ts): one row per user, so a run replays only the days
 * after it instead of the whole history. Dropped by the version, profile or first-day checks when it no longer applies.
 */
export const foldCheckpoints = pgTable("fold_checkpoints", {
  userId: userId().primaryKey(),
  day: day("day").notNull(),
  scoringVersion: integer("scoring_version").notNull(),
  /** The scoring options the fold saw (time zone, birth date, sex, height, max HR) and the history's first day. */
  inputsKey: text("inputs_key").notNull(),
  /** JSON text, not jsonb: jsonb reorders object keys, and journal impact's memo key hashes the fold's objects as written. */
  fold: text("fold").notNull(),
});

/** Per-minute series per day; `kind` e.g. "hr", "stress", "energy_bank", "load". */
export const intradaySeries = pgTable(
  "intraday_series",
  {
    userId: userId(),
    day: day("day").notNull(),
    kind: text("kind").notNull(),
    data: jsonb("data").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day, t.kind] })],
);

/** `period` is an ISO week (`2026-W40`) or a month (`2026-10`). */
export const reports = pgTable(
  "reports",
  {
    userId: userId(),
    period: text("period").notNull(),
    data: jsonb("data").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.period] })],
);

/** What scoring needs about the person. Absent until onboarding (the demo user's is seeded). */
/**
 * Sign-up invites from the admin panel. Only the token's SHA-256 is stored, so the link is shown once. Not per user:
 * an invite outlives the admin who made it, and keeps who used it until that account is deleted.
 */
export const invites = pgTable("invites", {
  id: serial("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  /** Who it is for, as the admin typed it ("Sam"). */
  label: text("label"),
  createdBy: integer("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: ts("created_at").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  usedBy: integer("used_by").references(() => user.id, { onDelete: "set null" }),
});

/** Server-wide settings an admin changes from the panel, one row per key. Unset keys fall back to the environment. */
export const serverSettings = pgTable("server_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const profile = pgTable("profile", {
  userId: userId().primaryKey(),
  birthDate: date("birth_date", { mode: "string" }).notNull(),
  sex: text("sex", { enum: ["male", "female"] }).notNull(),
  /** Measured max HR; null means estimate it from age. */
  maxHr: integer("max_hr"),
  heightCm: real("height_cm"),
  /** IANA zone the person lives in: their days start at local midnight there. Chosen at onboarding. */
  timeZone: text("time_zone").notNull(),
  /** How clock times are shown. Display only: a change does not recompute scores. */
  timeFormat: text("time_format", { enum: ["24", "12"] }).notNull().default("24"),
  /** Blood pressure guideline used for classification: ESH 2023 (Europe) or AHA/ACC 2017. */
  bpGuideline: text("bp_guideline", { enum: ["aha", "esh"] }).notNull().default("esh"),
  /** Keep nights following illness/alcohol/travel/air_travel tags out of HRV/RHR/resp/skin baselines. */
  excludeTaggedDays: boolean("exclude_tagged_days").notNull().default(true),
  /** Optional custom heart-rate zone lower bounds [z1, z2, z3, z4, z5] in bpm; null uses automatic HRR zones. */
  customHrZones: jsonb("custom_hr_zones").$type<number[] | null>(),
  /** Optional lactate threshold heart rate (bpm) for LTHR zone calculation. */
  lthr: integer("lthr"),
  /** Preferred HR zone calculation method. */
  hrZoneMethod: text("hr_zone_method", { enum: ["hrr", "hrmax", "lthr", "custom"] }).notNull().default("hrr"),
  /** Resting HR baseline policy used for zone basis reporting. */
  rhrBaselinePolicy: text("rhr_baseline_policy", { enum: ["rolling_7d", "rolling_30d", "manual"] }).notNull().default("rolling_30d"),
  /** Manual resting HR override (bpm) when rhrBaselinePolicy = "manual". */
  manualRhr: integer("manual_rhr"),
  /** Custom Home module order and hidden list (synced across devices via Edit Home). */
  homeLayout: jsonb("home_layout").$type<{ order: string[]; hidden: string[] } | null>(),
  updatedAt: ts("updated_at").notNull(),
});

/** Persistent AI coach memories extracted from chats or edited by the user; injected into instructions. */
export const coachMemories = pgTable(
  "coach_memories",
  {
    id: text("id").notNull(),
    userId: userId(),
    text: text("text").notNull(),
    category: text("category", { enum: ["condition", "medication", "injury", "goal", "preference", "other"] }).notNull().default("other"),
    status: text("status", { enum: ["active", "superseded"] }).notNull().default("active"),
    supersededBy: text("superseded_by"),
    sourceChat: text("source_chat"),
    sourceDay: day("source_day").notNull(),
    expiresDay: day("expires_day"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    index("coach_memories_active").on(t.userId, t.status, t.expiresDay),
  ],
);

/** Weekly & daily personal targets for Weekly Plan & Goals. */
export const weeklyGoals = pgTable("weekly_goals", {
  userId: userId().primaryKey(),
  sleepHoursTarget: real("sleep_hours_target").notNull().default(7.5),
  strainTarget: real("strain_target").notNull().default(12),
  zone13MinTarget: integer("zone13_min_target").notNull().default(150),
  zone45MinTarget: integer("zone45_min_target").notNull().default(75),
  strengthMinTarget: integer("strength_min_target").notNull().default(60),
  stepsDailyTarget: integer("steps_daily_target").notNull().default(8000),
  caloriesDailyTarget: integer("calories_daily_target"),
  updatedAt: ts("updated_at").notNull(),
});

/** A photo uploaded in Settings; it wins over the Google one. */
export const avatars = pgTable("avatars", {
  userId: userId().primaryKey(),
  bytes: bytea("bytes").notNull(),
  type: text("type").notNull(),
  updatedAt: ts("updated_at").notNull(),
});

/**
 * What the user logged in Pulse (water, food, weight, mood, symptoms, cycle), plus the water, food, weight and body fat
 * logged in other apps, one row per Google data point. `google_name` is the data point's name at Google (null: kept
 * locally only, as in demo mode).
 */
export const loggedEntries = pgTable(
  "logged_entries",
  {
    userId: userId(),
    id: text("id").notNull(),
    type: text("type").notNull(),
    ts: ts("ts").notNull(),
    day: day("day").notNull(),
    data: jsonb("data").notNull(),
    googleName: text("google_name"),
    /** `pulse`: logged in Pulse. `google`: logged in another app and brought home by the sync. */
    source: text("source").notNull().default("pulse"),
    /** Google's `dataSource.platform` for an entry from another app (`FITBIT`, `HEALTH_CONNECT`, ...); null for Pulse's own. */
    app: text("app"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("logged_entries_ts").on(t.userId, t.ts), index("logged_entries_day_type").on(t.userId, t.day, t.type)],
);

/**
 * The coach, per user: consent, the AI provider and model they chose, and their API key encrypted
 * (src/server/coach/crypto.ts; never sent to the browser or exported). `key_last4` is all Settings shows.
 */
export const coachSettings = pgTable("coach_settings", {
  userId: userId().primaryKey(),
  consentAt: ts("consent_at"),
  provider: text("provider"),
  model: text("model"),
  keyCiphertext: bytea("key_ciphertext"),
  keyLast4: text("key_last4"),
  /** The user's own notes on how the coach should talk to them (max 500 characters); appended under the rules. */
  customInstructions: text("custom_instructions"),
  /** Minutes after local midnight to send the "brief ready" notification; null = off. */
  briefMinute: integer("brief_minute"),
  /** The last local day that notification went out. */
  lastBriefDay: text("last_brief_day"),
  updatedAt: ts("updated_at").notNull(),
});

/**
 * The coach's wording as edited in the admin dashboard (src/server/coach/texts.ts): one row per saved version of a
 * key (`instructions`, `tool.<name>`, `tool.<name>.<param>`); the newest row per key is in use. Server-wide.
 */
export const coachPrompts = pgTable(
  "coach_prompts",
  {
    id: serial("id").primaryKey(),
    key: text("key").notNull(),
    body: text("body").notNull(),
    createdBy: integer("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("coach_prompts_key").on(t.key, t.id)],
);

/** Coach chats: the AI SDK's UIMessage[] as validated and saved by /api/coach. */
export const coachChats = pgTable(
  "coach_chats",
  {
    userId: userId(),
    id: text("id").notNull(),
    title: text("title").notNull(),
    messages: jsonb("messages").notNull(),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("coach_chats_recent").on(t.userId, t.updatedAt)],
);

/** One row per browser the user turned notifications on in. `last_*_day` dedupe the daily alerts (local YYYY-MM-DD). */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    userId: userId(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: ts("created_at").notNull(),
    lastRecoveryDay: day("last_recovery_day"),
    lastSyncAlertDay: day("last_sync_alert_day"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.endpoint] })],
);

/** Non-destructive overlay for workouts: raw `exercises` rows are never mutated. */
export const activityOverrides = pgTable(
  "activity_overrides",
  {
    userId: userId(),
    activityId: text("activity_id").notNull(),
    hidden: boolean("hidden").notNull().default(false),
    mergedInto: text("merged_into"),
    name: text("name"),
    type: text("type"),
    excludeFromLoad: boolean("exclude_from_load").notNull().default(false),
    excludeFromVo2max: boolean("exclude_from_vo2max").notNull().default(false),
    excludeFromBaseline: boolean("exclude_from_baseline").notNull().default(false),
    rpe: smallint("rpe"),
    surface: text("surface"),
    elevationGainM: real("elevation_gain_m"),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    notes: text("notes"),
    reason: text("reason"),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.activityId] }), index("activity_overrides_merged").on(t.userId, t.mergedInto)],
);

/** Non-destructive quality/exclusion flags for daily or range biometric points. */
export const dataPointFlags = pgTable(
  "data_point_flags",
  {
    userId: userId(),
    id: text("id").notNull(),
    entityType: text("entity_type").notNull(),
    day: day("day").notNull(),
    endDay: day("end_day"),
    flag: text("flag").notNull(),
    reason: text("reason"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("data_point_flags_day").on(t.userId, t.entityType, t.day)],
);

/** Reversible audit log for every MCP mutation (supports rollback via revert_mutation). */
export const mcpAuditLog = pgTable(
  "mcp_audit_log",
  {
    userId: userId(),
    id: text("id").notNull(),
    ts: ts("ts").notNull(),
    actor: text("actor").notNull().default("mcp"),
    tool: text("tool").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    reason: text("reason"),
    reverted: boolean("reverted").notNull().default(false),
    revertedAt: ts("reverted_at"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("mcp_audit_log_ts").on(t.userId, t.ts)],
);

/** Idempotency keys for MCP write operations. */
export const mcpIdempotency = pgTable(
  "mcp_idempotency",
  {
    userId: userId(),
    key: text("key").notNull(),
    tool: text("tool").notNull(),
    response: jsonb("response").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/** Structured training plans / mesocycles with phases and constraints. */
export const trainingPlans = pgTable(
  "training_plans",
  {
    userId: userId(),
    id: text("id").notNull(),
    name: text("name").notNull(),
    goal: text("goal").notNull(),
    startDay: day("start_day").notNull(),
    endDay: day("end_day").notNull(),
    status: text("status", { enum: ["draft", "active", "paused", "completed", "archived"] }).notNull().default("draft"),
    constraints: jsonb("constraints").$type<Record<string, unknown>>().notNull().default({}),
    phases: jsonb("phases").$type<Record<string, unknown>[]>().notNull().default([]),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("training_plans_status").on(t.userId, t.status, t.startDay)],
);

/** Structured planned workouts with interval steps and optional link to actual activities. */
export const plannedWorkouts = pgTable(
  "planned_workouts",
  {
    userId: userId(),
    id: text("id").notNull(),
    planId: text("plan_id"),
    day: day("day").notNull(),
    window: text("window", { enum: ["morning", "midday", "evening", "any"] }).notNull().default("any"),
    type: text("type").notNull(),
    title: text("title").notNull(),
    priority: text("priority", { enum: ["key", "support", "optional"] }).notNull().default("support"),
    targetDurationMin: integer("target_duration_min"),
    targetDistanceKm: real("target_distance_km"),
    targetStrainMin: real("target_strain_min"),
    targetStrainMax: real("target_strain_max"),
    expectedRecoveryHours: integer("expected_recovery_hours"),
    fuelingNotes: text("fueling_notes"),
    steps: jsonb("steps").$type<Record<string, unknown>[]>().notNull().default([]),
    status: text("status", { enum: ["planned", "completed", "skipped"] }).notNull().default("planned"),
    linkedActivityId: text("linked_activity_id"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    index("planned_workouts_day").on(t.userId, t.day),
    foreignKey({ columns: [t.userId, t.planId], foreignColumns: [trainingPlans.userId, trainingPlans.id] }).onDelete("cascade"),
  ],
);

/** Structured injury tracker consumed by validate_plan guardrails. */
export const injuries = pgTable(
  "injuries",
  {
    userId: userId(),
    id: text("id").notNull(),
    area: text("area").notNull(),
    severity: smallint("severity").notNull(),
    onsetDay: day("onset_day").notNull(),
    status: text("status", { enum: ["active", "recovering", "resolved"] }).notNull().default("active"),
    painTriggers: jsonb("pain_triggers").$type<string[]>().notNull().default([]),
    loadRestrictions: jsonb("load_restrictions").$type<string[]>().notNull().default([]),
    notes: text("notes"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("injuries_status").on(t.userId, t.status)],
);

/** Persisted agent/user analysis reports (workout reviews, weekly/block retrospectives). */
export const savedReports = pgTable(
  "saved_reports",
  {
    userId: userId(),
    id: text("id").notNull(),
    kind: text("kind", { enum: ["workout_review", "week", "month", "block", "custom"] }).notNull().default("custom"),
    title: text("title").notNull(),
    periodStart: day("period_start").notNull(),
    periodEnd: day("period_end").notNull(),
    linkedActivityIds: jsonb("linked_activity_ids").$type<string[]>().notNull().default([]),
    linkedPlanId: text("linked_plan_id"),
    markdown: text("markdown").notNull(),
    structuredSummary: jsonb("structured_summary").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index("saved_reports_period").on(t.userId, t.kind, t.periodEnd)],
);

/** Tables holding a user's synced Google data and what was computed from it (cleared on a Google account switch). */
export const SYNCED_TABLES = [
  syncState, rawPayloads, hrDays, stepsDays, dailyMetrics, sleepSegments, sleepSessions, exercises, dailyValues,
  healthRecords, intradayBiometrics, exerciseTelemetry, intradayDirty, dailyScores, intradaySeries, reports, foldCheckpoints,
] as const;

