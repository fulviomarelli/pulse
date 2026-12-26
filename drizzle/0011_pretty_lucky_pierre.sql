CREATE TABLE "api_tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"last_used_at" bigint,
	"created_at" bigint NOT NULL,
	"revoked_at" bigint,
	CONSTRAINT "api_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "blood_pressure_readings" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"measured_at" bigint NOT NULL,
	"day" date NOT NULL,
	"systolic" integer NOT NULL,
	"diastolic" integer NOT NULL,
	"pulse_bpm" integer,
	"position" text,
	"arm" text,
	"notes" text,
	"source" text NOT NULL,
	"external_id" text,
	"created_at" bigint NOT NULL,
	CONSTRAINT "blood_pressure_dedupe" UNIQUE("user_id","measured_at","systolic","diastolic")
);
--> statement-breakpoint
CREATE TABLE "body_composition_readings" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"measured_at" bigint NOT NULL,
	"day" date NOT NULL,
	"lean_mass_kg" double precision,
	"bone_mass_kg" double precision,
	"body_water_pct" double precision,
	"source" text NOT NULL,
	"external_id" text,
	"created_at" bigint NOT NULL,
	CONSTRAINT "body_composition_dedupe" UNIQUE("user_id","measured_at","source")
);
--> statement-breakpoint
CREATE TABLE "exercise_telemetry" (
	"user_id" integer NOT NULL,
	"exercise_id" text NOT NULL,
	"route_gz" "bytea",
	"laps_json" jsonb,
	"power_gz" "bytea",
	"speed_gz" "bytea",
	"cadence_gz" "bytea",
	"avg_power_w" double precision,
	"max_power_w" double precision,
	"avg_speed_mps" double precision,
	"avg_cadence" double precision,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "exercise_telemetry_user_id_exercise_id_pk" PRIMARY KEY("user_id","exercise_id")
);
--> statement-breakpoint
CREATE TABLE "intraday_biometrics" (
	"user_id" integer NOT NULL,
	"day" date NOT NULL,
	"type" text NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "intraday_biometrics_user_id_day_type_pk" PRIMARY KEY("user_id","day","type")
);
--> statement-breakpoint
ALTER TABLE "daily_metrics" ADD COLUMN "hrv_entropy" double precision;--> statement-breakpoint
ALTER TABLE "daily_metrics" ADD COLUMN "non_rem_hr_bpm" double precision;--> statement-breakpoint
ALTER TABLE "daily_metrics" ADD COLUMN "spo2_low_pct" double precision;--> statement-breakpoint
ALTER TABLE "daily_metrics" ADD COLUMN "spo2_high_pct" double precision;--> statement-breakpoint
ALTER TABLE "daily_metrics" ADD COLUMN "spo2_sd_pct" double precision;--> statement-breakpoint
ALTER TABLE "daily_metrics" ADD COLUMN "vo2max_generic" double precision;--> statement-breakpoint
ALTER TABLE "daily_metrics" ADD COLUMN "activity_level" text;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "active_duration_s" integer;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "avg_hr_bpm" double precision;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "steps" integer;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "azm" integer;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "zone_durations" jsonb;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "splits" jsonb;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "events" jsonb;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "hc_source" text;--> statement-breakpoint
ALTER TABLE "health_records" ADD COLUMN "waveform_gz" "bytea";--> statement-breakpoint
ALTER TABLE "sleep_sessions" ADD COLUMN "short_awakenings" jsonb;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blood_pressure_readings" ADD CONSTRAINT "blood_pressure_readings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "body_composition_readings" ADD CONSTRAINT "body_composition_readings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_telemetry" ADD CONSTRAINT "exercise_telemetry_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_telemetry" ADD CONSTRAINT "exercise_telemetry_user_id_exercise_id_exercises_user_id_id_fk" FOREIGN KEY ("user_id","exercise_id") REFERENCES "public"."exercises"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intraday_biometrics" ADD CONSTRAINT "intraday_biometrics_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_tokens_user" ON "api_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "blood_pressure_day" ON "blood_pressure_readings" USING btree ("user_id","day","measured_at");--> statement-breakpoint
CREATE INDEX "body_composition_day" ON "body_composition_readings" USING btree ("user_id","day","measured_at");--> statement-breakpoint
CREATE INDEX "intraday_biometrics_type" ON "intraday_biometrics" USING btree ("user_id","type","day");