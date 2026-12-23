ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "local_https" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "project_databases" ADD COLUMN IF NOT EXISTS "verify_tls" boolean DEFAULT false NOT NULL;
