ALTER TABLE "be_runs" ADD COLUMN "planned" integer;--> statement-breakpoint
ALTER TABLE "be_runs" ADD COLUMN "processed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "be_runs" ADD COLUMN "step" text;