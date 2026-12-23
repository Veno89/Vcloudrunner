ALTER TYPE "deployment_status" ADD VALUE IF NOT EXISTS 'superseded';
--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "git_repository_url" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "source_type" varchar(16) DEFAULT 'git' NOT NULL;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "source_folder_id" varchar(64);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "source_folder_path" text;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "source_image" text;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "visibility" varchar(16) DEFAULT 'local' NOT NULL;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "network_port" integer;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "projects_network_port_unique" ON "projects" ("network_port");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "source_snapshots" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "project_id" uuid REFERENCES "projects"("id") ON DELETE CASCADE,
  "folder_id" varchar(64),
  "folder_name" varchar(255),
  "folder_path" text,
  "status" varchar(16) DEFAULT 'pending' NOT NULL,
  "file_count" integer DEFAULT 0 NOT NULL,
  "size_bytes" bigint DEFAULT 0 NOT NULL,
  "content_hash" varchar(64),
  "analysis" jsonb,
  "report" jsonb,
  "sealed_env" text,
  "error_code" varchar(64),
  "error_message" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_snapshots_project_id_idx" ON "source_snapshots" ("project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_snapshots_user_id_idx" ON "source_snapshots" ("user_id");
--> statement-breakpoint
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "stage" varchar(24);
--> statement-breakpoint
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "image_tag" varchar(255);
--> statement-breakpoint
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "source_snapshot_id" uuid REFERENCES "source_snapshots"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "error_code" varchar(64);
--> statement-breakpoint
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "error_message" text;
--> statement-breakpoint
ALTER TABLE "containers" ALTER COLUMN "host_port" DROP NOT NULL;
--> statement-breakpoint
DROP INDEX IF EXISTS "deployments_project_service_single_active_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "deployments_project_service_single_active_idx"
  ON "deployments" ("project_id", "service_name")
  WHERE "status" IN ('queued', 'building');
--> statement-breakpoint
ALTER TABLE "project_databases" ADD COLUMN IF NOT EXISTS "env_key" varchar(255);
