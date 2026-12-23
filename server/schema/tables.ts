import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/** Not exported: the server makes the schema itself, so that a login which may not create one can still start. */
const mail = pgSchema("mail");

const bytea = customType<{ data: Uint8Array }>({ dataType: () => "bytea" });
const at = (name: string) => timestamp(name, { withTimezone: true });

export const providers = mail.table("providers", {
  name: text("name").primaryKey(),
  kind: text("kind").notNull(),
  settings: jsonb("settings").notNull(),
  sealedSecret: text("sealed_secret").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const keys = mail.table(
  "keys",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    hash: bytea("hash").notNull().unique(),
    hint: text("hint").notNull(),
    /** Empty once the key is revoked and its provider deleted. */
    provider: text("provider").references(() => providers.name, {
      onDelete: "set null",
    }),
    allowedSenders: text("allowed_senders").array().notNull(),
    limitRecipients: integer("limit_recipients").notNull(),
    limitPer: text("limit_per").notNull(),
    windowStartedAt: at("window_started_at").notNull().defaultNow(),
    used: bigint("used", { mode: "number" }).notNull().default(0),
    paused: text("paused"),
    /** Feedback from before this moment no longer pauses the key. */
    resumedAt: at("resumed_at").notNull().defaultNow(),
    createdAt: at("created_at").notNull().defaultNow(),
    expiresAt: at("expires_at"),
    revokedAt: at("revoked_at"),
  },
  (table) => [
    index("keys_provider").on(table.provider),
    check(
      "keys_provider_while_active",
      sql`${table.provider} is not null or ${table.revokedAt} is not null`,
    ),
    check("keys_limit_recipients_positive", sql`${table.limitRecipients} > 0`),
    check(
      "keys_allowed_senders_some",
      sql`pg_catalog.cardinality(${table.allowedSenders}) > 0`,
    ),
  ],
);

export const templates = mail.table(
  "templates",
  {
    name: text("name").notNull(),
    version: integer("version").notNull(),
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    html: text("html"),
    variables: jsonb("variables").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.name, table.version] })],
);

export const messages = mail.table(
  "messages",
  {
    id: uuid("id").primaryKey(),
    keyId: uuid("key_id")
      .notNull()
      .references(() => keys.id),
    /** The one last used, or the key's when it was accepted. */
    provider: text("provider").notNull(),
    status: text("status").notNull(),
    sender: text("sender").notNull(),
    to: text("to").array().notNull(),
    cc: text("cc").array().notNull(),
    bcc: text("bcc").array().notNull(),
    recipients: integer("recipients").notNull(),
    subject: text("subject").notNull(),
    template: text("template"),
    templateVersion: integer("template_version"),
    /** Bodies, headers and files, sealed; dropped once the message has left the queue. */
    sealedContent: text("sealed_content"),
    idempotencyKey: text("idempotency_key"),
    fingerprint: bytea("fingerprint"),
    attempts: integer("attempts").notNull().default(0),
    /** Attempts that ended without the provider's answer. */
    unconfirmed: integer("unconfirmed").notNull().default(0),
    lastFailure: text("last_failure"),
    providerMessageId: text("provider_message_id"),
    /** The attempt that holds a `sending` message: only it may record the outcome. */
    claim: uuid("claim"),
    /** For `queued`, when it is due; for `sending`, when the attempt counts as lost. */
    nextAttemptAt: at("next_attempt_at"),
    createdAt: at("created_at").notNull().defaultNow(),
    sentAt: at("sent_at"),
  },
  (table) => [
    uniqueIndex("messages_idempotency").on(table.keyId, table.idempotencyKey),
    index("messages_key").on(table.keyId, table.id),
    index("messages_key_created").on(table.keyId, table.createdAt),
    index("messages_created_at").on(table.createdAt),
    index("messages_due")
      .on(table.keyId, table.nextAttemptAt)
      .where(sql`next_attempt_at is not null`),
  ],
);

export const events = mail.table(
  "events",
  {
    id: uuid("id").primaryKey(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    recipient: text("recipient"),
    bounceKind: text("bounce_kind"),
    occurredAt: at("occurred_at").notNull(),
  },
  (table) => [index("events_message").on(table.messageId, table.id)],
);

export const suppressions = mail.table("suppressions", {
  address: text("address").primaryKey(),
  reason: text("reason").notNull(),
  messageId: uuid("message_id"),
  createdAt: at("created_at").notNull().defaultNow(),
});

/** Provider notifications already recorded, so one sent again changes nothing. */
export const notices = mail.table(
  "notices",
  {
    provider: text("provider").notNull(),
    id: text("id").notNull(),
    receivedAt: at("received_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.id] }),
    index("notices_received_at").on(table.receivedAt),
  ],
);
