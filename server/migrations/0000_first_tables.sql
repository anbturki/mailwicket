CREATE TABLE "mail"."events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"message_id" uuid NOT NULL,
	"type" text NOT NULL,
	"recipient" text,
	"bounce_kind" text,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail"."keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"hash" "bytea" NOT NULL,
	"hint" text NOT NULL,
	"provider" text,
	"allowed_senders" text[] NOT NULL,
	"limit_recipients" integer NOT NULL,
	"limit_per" text NOT NULL,
	"window_started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used" bigint DEFAULT 0 NOT NULL,
	"paused" text,
	"resumed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "keys_hash_unique" UNIQUE("hash"),
	CONSTRAINT "keys_provider_while_active" CHECK ("mail"."keys"."provider" is not null or "mail"."keys"."revoked_at" is not null),
	CONSTRAINT "keys_limit_recipients_positive" CHECK ("mail"."keys"."limit_recipients" > 0),
	CONSTRAINT "keys_allowed_senders_some" CHECK (pg_catalog.cardinality("mail"."keys"."allowed_senders") > 0)
);
--> statement-breakpoint
CREATE TABLE "mail"."messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"status" text NOT NULL,
	"sender" text NOT NULL,
	"to" text[] NOT NULL,
	"cc" text[] NOT NULL,
	"bcc" text[] NOT NULL,
	"recipients" integer NOT NULL,
	"subject" text NOT NULL,
	"template" text,
	"template_version" integer,
	"sealed_content" text,
	"idempotency_key" text,
	"fingerprint" "bytea",
	"attempts" integer DEFAULT 0 NOT NULL,
	"unconfirmed" integer DEFAULT 0 NOT NULL,
	"last_failure" text,
	"provider_message_id" text,
	"claim" uuid,
	"next_attempt_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mail"."notices" (
	"provider" text NOT NULL,
	"id" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notices_provider_id_pk" PRIMARY KEY("provider","id")
);
--> statement-breakpoint
CREATE TABLE "mail"."providers" (
	"name" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"settings" jsonb NOT NULL,
	"sealed_secret" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail"."suppressions" (
	"address" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"message_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail"."templates" (
	"name" text NOT NULL,
	"version" integer NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL,
	"html" text,
	"variables" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "templates_name_version_pk" PRIMARY KEY("name","version")
);
--> statement-breakpoint
ALTER TABLE "mail"."events" ADD CONSTRAINT "events_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "mail"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail"."keys" ADD CONSTRAINT "keys_provider_providers_name_fk" FOREIGN KEY ("provider") REFERENCES "mail"."providers"("name") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail"."messages" ADD CONSTRAINT "messages_key_id_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "mail"."keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_message" ON "mail"."events" USING btree ("message_id","id");--> statement-breakpoint
CREATE INDEX "keys_provider" ON "mail"."keys" USING btree ("provider");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_idempotency" ON "mail"."messages" USING btree ("key_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "messages_key" ON "mail"."messages" USING btree ("key_id","id");--> statement-breakpoint
CREATE INDEX "messages_key_created" ON "mail"."messages" USING btree ("key_id","created_at");--> statement-breakpoint
CREATE INDEX "messages_created_at" ON "mail"."messages" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "messages_due" ON "mail"."messages" USING btree ("key_id","next_attempt_at") WHERE next_attempt_at is not null;--> statement-breakpoint
CREATE INDEX "notices_received_at" ON "mail"."notices" USING btree ("received_at");