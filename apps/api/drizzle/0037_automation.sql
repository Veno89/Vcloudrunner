ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "auto_deploy" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "auto_deploy_commit" varchar(64);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "auto_deploy_error" text;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "auto_deploy_checked_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduled_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "name" varchar(64) NOT NULL,
  "path" text NOT NULL,
  "method" varchar(8) DEFAULT 'GET' NOT NULL,
  "secret_setting" varchar(255),
  "interval_minutes" integer,
  "frequency" varchar(16),
  "weekday" integer DEFAULT 1 NOT NULL,
  "time" varchar(5),
  "time_zone" varchar(64) DEFAULT 'UTC' NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "next_run_at" timestamp with time zone,
  "last_run_at" timestamp with time zone,
  "last_status" integer,
  "last_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scheduled_requests_next_run_idx" ON "scheduled_requests" ("enabled", "next_run_at");
