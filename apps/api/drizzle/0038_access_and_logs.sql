CREATE TABLE "saved_logs" (
	"deployment_id" uuid PRIMARY KEY NOT NULL,
	"content" text NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "access_password_hash" text;--> statement-breakpoint
ALTER TABLE "saved_logs" ADD CONSTRAINT "saved_logs_deployment_id_deployments_id_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."deployments"("id") ON DELETE cascade ON UPDATE no action;