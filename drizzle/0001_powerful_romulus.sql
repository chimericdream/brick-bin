CREATE TYPE "public"."be_lookup_status" AS ENUM('ok', 'not_found', 'error');--> statement-breakpoint
CREATE TYPE "public"."be_run_kind" AS ENUM('sync', 'refresh');--> statement-breakpoint
CREATE TYPE "public"."be_run_status" AS ENUM('running', 'succeeded', 'failed', 'stopped_quota');--> statement-breakpoint
CREATE TYPE "public"."be_sync_status" AS ENUM('synced', 'error', 'not_found', 'uncertain');--> statement-breakpoint
CREATE TYPE "public"."be_unknown_copies" AS ENUM('leave', 'delete');--> statement-breakpoint
CREATE TABLE "be_copy_sync" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"copy_id" uuid,
	"be_item_id" bigint,
	"sent_set_number" text NOT NULL,
	"sent_condition" text NOT NULL,
	"sent_at" timestamp with time zone,
	"status" "be_sync_status" DEFAULT 'synced' NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"last_error" text,
	"be_value_cents" integer,
	"be_retired" boolean,
	"be_value_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "be_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"kind" "be_run_kind" NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" "be_run_status" DEFAULT 'running' NOT NULL,
	"started_by_user_id" uuid,
	"adds" integer DEFAULT 0 NOT NULL,
	"updates" integer DEFAULT 0 NOT NULL,
	"removes" integer DEFAULT 0 NOT NULL,
	"unknown_removed" integer DEFAULT 0 NOT NULL,
	"pulls" integer DEFAULT 0 NOT NULL,
	"lookups" integer DEFAULT 0 NOT NULL,
	"not_found" integer DEFAULT 0 NOT NULL,
	"errors" integer DEFAULT 0 NOT NULL,
	"removed_unknown" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quota_before" integer,
	"quota_after" integer,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "be_settings" (
	"household_id" uuid PRIMARY KEY NOT NULL,
	"unknown_copies" "be_unknown_copies" DEFAULT 'leave' NOT NULL,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "set_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"set_id" uuid NOT NULL,
	"be_set_number" text NOT NULL,
	"status" "be_lookup_status" NOT NULL,
	"fetched_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"last_error" text,
	"value_new_cents" integer,
	"value_used_cents" integer,
	"value_used_low_cents" integer,
	"value_used_high_cents" integer,
	"retired" boolean,
	"retired_date" date,
	"retail_price_us_cents" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "be_copy_sync" ADD CONSTRAINT "be_copy_sync_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "be_copy_sync" ADD CONSTRAINT "be_copy_sync_copy_id_copies_id_fk" FOREIGN KEY ("copy_id") REFERENCES "public"."copies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "be_runs" ADD CONSTRAINT "be_runs_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "be_runs" ADD CONSTRAINT "be_runs_started_by_user_id_users_id_fk" FOREIGN KEY ("started_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "be_settings" ADD CONSTRAINT "be_settings_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "be_settings" ADD CONSTRAINT "be_settings_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "be_settings" ADD CONSTRAINT "be_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "set_values" ADD CONSTRAINT "set_values_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "set_values" ADD CONSTRAINT "set_values_set_id_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "be_copy_sync_household_idx" ON "be_copy_sync" USING btree ("household_id");--> statement-breakpoint
CREATE UNIQUE INDEX "be_copy_sync_copy_idx" ON "be_copy_sync" USING btree ("copy_id");--> statement-breakpoint
CREATE UNIQUE INDEX "be_copy_sync_item_idx" ON "be_copy_sync" USING btree ("household_id","be_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "be_runs_one_running" ON "be_runs" USING btree ("household_id") WHERE "be_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "be_runs_household_idx" ON "be_runs" USING btree ("household_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "set_values_set_idx" ON "set_values" USING btree ("household_id","set_id");