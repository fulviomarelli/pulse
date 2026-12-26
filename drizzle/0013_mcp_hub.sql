CREATE TABLE "activity_overrides" (
	"user_id" integer NOT NULL,
	"activity_id" text NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"merged_into" text,
	"name" text,
	"type" text,
	"exclude_from_load" boolean DEFAULT false NOT NULL,
	"exclude_from_vo2max" boolean DEFAULT false NOT NULL,
	"exclude_from_baseline" boolean DEFAULT false NOT NULL,
	"rpe" smallint,
	"surface" text,
	"elevation_gain_m" double precision,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" text,
	"reason" text,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "activity_overrides_user_id_activity_id_pk" PRIMARY KEY("user_id","activity_id")
);
--> statement-breakpoint
CREATE TABLE "data_point_flags" (
	"user_id" integer NOT NULL,
	"id" text NOT NULL,
	"entity_type" text NOT NULL,
	"day" date NOT NULL,
	"end_day" date,
	"flag" text NOT NULL,
	"reason" text,
	"created_at" bigint NOT NULL,
	CONSTRAINT "data_point_flags_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "injuries" (
	"user_id" integer NOT NULL,
	"id" text NOT NULL,
	"area" text NOT NULL,
	"severity" smallint NOT NULL,
	"onset_day" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"pain_triggers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"load_restrictions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "injuries_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "mcp_audit_log" (
	"user_id" integer NOT NULL,
	"id" text NOT NULL,
	"ts" bigint NOT NULL,
	"actor" text DEFAULT 'mcp' NOT NULL,
	"tool" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"reason" text,
	"reverted" boolean DEFAULT false NOT NULL,
	"reverted_at" bigint,
	CONSTRAINT "mcp_audit_log_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "mcp_idempotency" (
	"user_id" integer NOT NULL,
	"key" text NOT NULL,
	"tool" text NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "mcp_idempotency_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "planned_workouts" (
	"user_id" integer NOT NULL,
	"id" text NOT NULL,
	"plan_id" text,
	"day" date NOT NULL,
	"window" text DEFAULT 'any' NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"priority" text DEFAULT 'support' NOT NULL,
	"target_duration_min" integer,
	"target_distance_km" double precision,
	"target_strain_min" double precision,
	"target_strain_max" double precision,
	"expected_recovery_hours" integer,
	"fueling_notes" text,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"linked_activity_id" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "planned_workouts_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "saved_reports" (
	"user_id" integer NOT NULL,
	"id" text NOT NULL,
	"kind" text DEFAULT 'custom' NOT NULL,
	"title" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"linked_activity_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"linked_plan_id" text,
	"markdown" text NOT NULL,
	"structured_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "saved_reports_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "training_plans" (
	"user_id" integer NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"goal" text NOT NULL,
	"start_day" date NOT NULL,
	"end_day" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"constraints" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"phases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "training_plans_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "lthr" integer;--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "hr_zone_method" text DEFAULT 'hrr' NOT NULL;--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "rhr_baseline_policy" text DEFAULT 'rolling_30d' NOT NULL;--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "manual_rhr" integer;--> statement-breakpoint
ALTER TABLE "activity_overrides" ADD CONSTRAINT "activity_overrides_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_point_flags" ADD CONSTRAINT "data_point_flags_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "injuries" ADD CONSTRAINT "injuries_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_audit_log" ADD CONSTRAINT "mcp_audit_log_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_idempotency" ADD CONSTRAINT "mcp_idempotency_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_workouts" ADD CONSTRAINT "planned_workouts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_workouts" ADD CONSTRAINT "planned_workouts_user_id_plan_id_training_plans_user_id_id_fk" FOREIGN KEY ("user_id","plan_id") REFERENCES "public"."training_plans"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_reports" ADD CONSTRAINT "saved_reports_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_plans" ADD CONSTRAINT "training_plans_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_overrides_merged" ON "activity_overrides" USING btree ("user_id","merged_into");--> statement-breakpoint
CREATE INDEX "data_point_flags_day" ON "data_point_flags" USING btree ("user_id","entity_type","day");--> statement-breakpoint
CREATE INDEX "injuries_status" ON "injuries" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "mcp_audit_log_ts" ON "mcp_audit_log" USING btree ("user_id","ts");--> statement-breakpoint
CREATE INDEX "planned_workouts_day" ON "planned_workouts" USING btree ("user_id","day");--> statement-breakpoint
CREATE INDEX "saved_reports_period" ON "saved_reports" USING btree ("user_id","kind","period_end");--> statement-breakpoint
CREATE INDEX "training_plans_status" ON "training_plans" USING btree ("user_id","status","start_day");