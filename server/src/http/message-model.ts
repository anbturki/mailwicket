import { z } from "zod";
import type { FeedbackInput, MessageInput } from "../../../client/src/types";
import { isHeaderSafe } from "../application/addresses";
import { isFileType } from "../application/message-rules";
import { VARIABLE_NAME } from "../application/templates";
import {
  BOUNCE_KINDS,
  FEEDBACK_TYPES,
  MESSAGE_HEADERS,
  MESSAGE_LIMITS,
  TEMPLATE_LIMITS,
} from "../constants";
import { nameSchema } from "./shared-model";

/** Longer than any mailbox with a name; the address itself is read later, by one parser. */
const MAX_FIELD_LENGTH = 512;

const field = z.string().min(3).max(MAX_FIELD_LENGTH);
const recipients = z.array(field).max(MESSAGE_LIMITS.recipients);

/** Visible ASCII in one line: anything else could end the header and begin another. */
const headerValue = z
  .string()
  .max(MESSAGE_LIMITS.headerLength)
  .regex(/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/, "one line of ASCII text");

const headers = z.strictObject(
  Object.fromEntries(
    MESSAGE_HEADERS.map((name) => [name, headerValue.optional()]),
  ),
);

const attachment = z.strictObject({
  filename: z
    .string()
    .min(1)
    .max(MESSAGE_LIMITS.filenameLength)
    .refine(
      (name) => isHeaderSafe(name) && !/[\\/"]/.test(name),
      "a file name without a path, quotes or line breaks",
    ),
  content_type: z
    .string()
    .refine(isFileType, "a type such as application/pdf, without parameters"),
  content: z.base64(),
});

export const templateValuesSchema = z.record(
  z.string().regex(VARIABLE_NAME, "a variable name"),
  z.union([
    z.string().max(TEMPLATE_LIMITS.textValueLength),
    z.number().refine(Number.isFinite),
  ]),
);

export const messageInputSchema = z.strictObject({
  from: field,
  to: z.union([field, recipients.min(1)]),
  cc: recipients.optional(),
  bcc: recipients.optional(),
  reply_to: field.optional(),
  subject: z.string().max(MESSAGE_LIMITS.subjectLength).optional(),
  text: z.string().optional(),
  html: z.string().optional(),
  template: z
    .strictObject({
      name: nameSchema,
      version: z.int32().positive().optional(),
      values: templateValuesSchema.optional(),
    })
    .optional(),
  headers: headers.optional(),
  attachments: z.array(attachment).max(MESSAGE_LIMITS.attachments).optional(),
}) satisfies z.ZodType<MessageInput>;

export const feedbackInputSchema = z.strictObject({
  type: z.enum(FEEDBACK_TYPES),
  recipient: field,
  bounce_kind: z.enum(BOUNCE_KINDS).optional(),
}) satisfies z.ZodType<FeedbackInput>;
