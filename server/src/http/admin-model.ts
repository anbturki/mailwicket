import { z } from "zod";
import type {
  ProviderInput,
  SendingKeyChange,
  SendingKeyInput,
  TemplateInput,
} from "../../../client/src/types";
import { VARIABLE_NAME } from "../application/templates";
import {
  LIMIT_WINDOWS,
  MESSAGE_LIMITS,
  PROVIDER_KIND,
  SMTP_SECURITIES,
  TEMPLATE_LIMITS,
  VARIABLE_TYPES,
} from "../constants";
import { templateValuesSchema } from "./message-model";
import { nameSchema } from "./shared-model";

const MAX_SECRET_LENGTH = 4_096;
const MAX_ALLOWED_SENDERS = 100;
const MAX_RECIPIENTS = 100_000_000;
const MAX_PORT = 65_535;

/** A database cannot keep the null character in text. */
const storable = z
  .string()
  .refine((text) => !text.includes("\0"), "no null characters");
const oneLine = z
  .string()
  .min(1)
  .max(MAX_SECRET_LENGTH)
  .refine((text) => !/\p{Cc}/u.test(text), "one line of text");
const ascii = (maximum: number) =>
  z
    .string()
    .max(maximum)
    .regex(/^[\x21-\x7e]+$/, "visible ASCII characters only");

const smtpInput = z.strictObject({
  kind: z.literal(PROVIDER_KIND.smtp),
  host: z
    .string()
    .max(253)
    .regex(
      /^([A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?|[0-9A-Fa-f:]*:[0-9A-Fa-f:.]*)$/,
      "a host name or an IP address, without a port",
    ),
  port: z.number().int().positive().max(MAX_PORT),
  security: z.enum(SMTP_SECURITIES),
  username: oneLine.optional(),
  password: oneLine.optional(),
});

const sesInput = z.strictObject({
  kind: z.literal(PROVIDER_KIND.ses),
  region: ascii(32),
  access_key_id: ascii(128),
  secret_access_key: ascii(MAX_SECRET_LENGTH).optional(),
  configuration_set: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, "a configuration set's name")
    .optional(),
  topic_arn: z
    .string()
    .regex(
      /^arn:aws(-us-gov)?:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/,
      "the ARN of a standard SNS topic",
    )
    .optional(),
});

export const providerInputSchema = z.discriminatedUnion("kind", [
  smtpInput,
  sesInput,
]) satisfies z.ZodType<ProviderInput>;

export const keyInputSchema = z.strictObject({
  name: storable.min(1).max(MESSAGE_LIMITS.nameLength),
  provider: nameSchema,
  allowed_senders: z.array(z.string().max(320)).min(1).max(MAX_ALLOWED_SENDERS),
  limit: z.strictObject({
    recipients: z.number().int().positive().max(MAX_RECIPIENTS),
    per: z.enum(LIMIT_WINDOWS),
  }),
  expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
}) satisfies z.ZodType<SendingKeyInput>;

export const keyChangeSchema = keyInputSchema.partial().extend({
  paused: z.boolean().optional(),
}) satisfies z.ZodType<SendingKeyChange>;

export const templateInputSchema = z.strictObject({
  subject: storable.min(1).max(TEMPLATE_LIMITS.subjectLength),
  text: storable.min(1),
  html: storable.nullable().optional(),
  variables: z
    .array(
      z.strictObject({
        name: z.string().regex(VARIABLE_NAME, "a variable name"),
        type: z.enum(VARIABLE_TYPES),
        default: z
          .union([storable.max(TEMPLATE_LIMITS.textValueLength), z.number()])
          .optional(),
      }),
    )
    .max(TEMPLATE_LIMITS.variables)
    .optional(),
}) satisfies z.ZodType<TemplateInput>;

export const renderInputSchema = z.strictObject({
  version: z.int32().positive().optional(),
  values: templateValuesSchema.default({}),
});
