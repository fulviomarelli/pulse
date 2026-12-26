CREATE TABLE "coach_memories" (
	"id" text NOT NULL,
	"user_id" integer NOT NULL,
	"text" text NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"superseded_by" text,
	"source_chat" text,
	"source_day" date NOT NULL,
	"expires_day" date,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "coach_memories_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "weekly_goals" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"sleep_hours_target" double precision DEFAULT 7.5 NOT NULL,
	"strain_target" double precision DEFAULT 12 NOT NULL,
	"zone13_min_target" integer DEFAULT 150 NOT NULL,
	"zone45_min_target" integer DEFAULT 75 NOT NULL,
	"strength_min_target" integer DEFAULT 60 NOT NULL,
	"steps_daily_target" integer DEFAULT 8000 NOT NULL,
	"calories_daily_target" integer,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "bp_guideline" text DEFAULT 'esh' NOT NULL;--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "exclude_tagged_days" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "custom_hr_zones" jsonb;--> statement-breakpoint
ALTER TABLE "coach_memories" ADD CONSTRAINT "coach_memories_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_goals" ADD CONSTRAINT "weekly_goals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "coach_memories_active" ON "coach_memories" USING btree ("user_id","status","expires_day");