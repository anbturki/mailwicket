import { z } from "zod";
import type {
  Message,
  MessageEvent,
  Page,
  SendingKey,
  Suppression,
  Template,
} from "../../../client/src/types";
import type {
  ProviderSettings,
  StoredProvider,
} from "../application/mail-store";
import {
  BOUNCE_KINDS,
  EVENT_TYPES,
  LIMIT_WINDOWS,
  MESSAGE_STATUSES,
  PAUSE_REASONS,
  PROVIDER_KIND,
  SEND_FAILURES,
  SES_REGIONS,
  SMTP_SECURITIES,
  SUPPRESSION_REASONS,
  VARIABLE_TYPES,
} from "../constants";
import type { Query } from "./postgres-database";

const instant = z.date().transform((date) => date.toISOString());

const settings = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal(PROVIDER_KIND.smtp),
    host: z.string(),
    port: z.number(),
    security: z.enum(SMTP_SECURITIES),
    username: z.string().nullable(),
  }),
  z.object({
    kind: z.literal(PROVIDER_KIND.ses),
    region: z.enum(SES_REGIONS),
    access_key_id: z.string(),
    configuration_set: z.string().nullable(),
    topic_arn: z.string().nullable(),
  }),
]) satisfies z.ZodType<ProviderSettings>;

export const providerRow = z.object({
  name: z.string(),
  settings,
  sealed_secret: z.string(),
  created_at: instant,
  updated_at: instant,
}) satisfies z.ZodType<StoredProvider>;

export const keyRow = z
  .object({
    id: z.string(),
    name: z.string(),
    hint: z.string(),
    provider: z.string().nullable(),
    allowed_senders: z.array(z.string()),
    limit_recipients: z.number(),
    limit_per: z.enum(LIMIT_WINDOWS),
    used: z.coerce.number(),
    paused: z.enum(PAUSE_REASONS).nullable(),
    created_at: instant,
    expires_at: instant.nullable(),
    revoked_at: instant.nullable(),
  })
  .transform(({ limit_recipients, limit_per, ...key }): SendingKey => {
    const limit = { recipients: limit_recipients, per: limit_per };
    return { ...key, limit };
  });

export const templateRow = z.object({
  name: z.string(),
  version: z.number(),
  subject: z.string(),
  text: z.string(),
  html: z.string().nullable(),
  variables: z.array(
    z.object({
      name: z.string(),
      type: z.enum(VARIABLE_TYPES),
      default: z.union([z.string(), z.number()]).optional(),
    }),
  ),
  created_at: instant,
}) satisfies z.ZodType<Template>;

export const messageRow = z
  .object({
    id: z.string(),
    key_id: z.string(),
    provider: z.string(),
    status: z.enum(MESSAGE_STATUSES),
    sender: z.string(),
    to: z.array(z.string()),
    cc: z.array(z.string()),
    bcc: z.array(z.string()),
    subject: z.string(),
    template: z.string().nullable(),
    template_version: z.number().nullable(),
    attempts: z.number(),
    last_failure: z.enum(SEND_FAILURES).nullable(),
    provider_message_id: z.string().nullable(),
    created_at: instant,
    next_attempt_at: instant.nullable(),
    sent_at: instant.nullable(),
  })
  .transform(
    ({ sender, template, template_version, ...message }): Message => ({
      ...message,
      from: sender,
      template:
        template === null || template_version === null
          ? null
          : { name: template, version: template_version },
    }),
  );

export const eventRow = z.object({
  id: z.string(),
  type: z.enum(EVENT_TYPES),
  recipient: z.string().nullable(),
  bounce_kind: z.enum(BOUNCE_KINDS).nullable(),
  occurred_at: instant,
}) satisfies z.ZodType<MessageEvent>;

export const suppressionRow = z.object({
  address: z.string(),
  reason: z.enum(SUPPRESSION_REASONS),
  message_id: z.string().nullable(),
  created_at: instant,
}) satisfies z.ZodType<Suppression>;

export async function readOne<Schema extends z.ZodType>(
  sql: Query,
  schema: Schema,
  text: string,
  values: readonly unknown[],
): Promise<z.infer<Schema> | null> {
  const [row] = await sql.query(text, values);
  return row === undefined ? null : schema.parse(row);
}

/** Reads one row more than asked for, to know whether another page follows. */
export async function readPage<Schema extends z.ZodType>(
  sql: Query,
  statement: { readonly text: string; readonly values: readonly unknown[] },
  shape: {
    readonly schema: Schema;
    readonly limit: number;
    readonly keyOf: (row: z.infer<Schema>) => string;
  },
): Promise<Page<z.infer<Schema>>> {
  const { text, values } = statement;
  const limitAt = `$${values.length + 1}`;
  const rows = await sql.query(`${text} limit ${limitAt}`, [
    ...values,
    shape.limit + 1,
  ]);
  const data = rows.slice(0, shape.limit).map((row) => shape.schema.parse(row));
  const last = data.at(-1);
  const hasMore = rows.length > shape.limit && last !== undefined;
  return { data, next_cursor: hasMore ? shape.keyOf(last) : null };
}
