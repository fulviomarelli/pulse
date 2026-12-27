CREATE TABLE "lab_results" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"day" date NOT NULL,
	"measured_at" bigint NOT NULL,
	"total_chol_mg_dl" double precision,
	"hdl_mg_dl" double precision,
	"chol_hdl_ratio" double precision,
	"egfr" double precision,
	"fasting_glucose_mg_dl" double precision,
	"fasting_insulin_uiu_ml" double precision,
	"homa_ir" double precision,
	"hba1c_pct" double precision,
	"ldl_mg_dl" double precision,
	"triglycerides_mg_dl" double precision,
	"apo_b_mg_dl" double precision,
	"notes" text,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lab_results_user_day" ON "lab_results" USING btree ("user_id","day","measured_at");