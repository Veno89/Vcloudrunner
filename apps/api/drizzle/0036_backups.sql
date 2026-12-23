CREATE TABLE IF NOT EXISTS "platform_settings" (
  "key" varchar(64) PRIMARY KEY NOT NULL,
  "value" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "backups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "origin" varchar(16) DEFAULT 'local' NOT NULL,
  "trigger" varchar(16) DEFAULT 'manual' NOT NULL,
  "status" varchar(16) DEFAULT 'running' NOT NULL,
  "step" text,
  "contents" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "sealed_key" text,
  "sealed_about" text,
  "size_bytes" bigint DEFAULT 0 NOT NULL,
  "checked" jsonb,
  "checked_at" timestamp with time zone,
  "copy_status" varchar(16),
  "copy_error" text,
  "copy_attempted_at" timestamp with time zone,
  "error_message" text,
  "made_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "backups_created_at_idx" ON "backups" ("created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "backup_restores" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "backup_id" uuid REFERENCES "backups"("id") ON DELETE set null,
  "project_id" uuid REFERENCES "projects"("id") ON DELETE set null,
  "project_name" varchar(64) NOT NULL,
  "status" varchar(16) DEFAULT 'running' NOT NULL,
  "step" text,
  "error_message" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);
