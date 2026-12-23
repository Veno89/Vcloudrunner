CREATE TABLE IF NOT EXISTS "resource_samples" (
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "sampled_at" timestamp with time zone DEFAULT now() NOT NULL,
  "cpu_percent" real,
  "memory_bytes" bigint NOT NULL,
  CONSTRAINT "resource_samples_pk" PRIMARY KEY ("project_id", "sampled_at")
);
