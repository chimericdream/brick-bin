ALTER TABLE "be_settings" ADD COLUMN "last_pull_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "be_settings" ADD COLUMN "last_pull_confirms_ours" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "be_settings" ADD COLUMN "last_pull_unknown" jsonb DEFAULT '[]'::jsonb NOT NULL;