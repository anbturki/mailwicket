import { createHmac, hkdfSync } from "node:crypto";
import { z } from "zod";
import type { OutgoingMail } from "./mail-sender";
import type { MessageToStore } from "./mail-store";

/** Seals text for one place: opened with another context, it does not open. */
export interface SecretBox {
  seal(secret: string, context: string): string;
  open(sealed: string, context: string): string;
}

/** What a waiting message holds besides its log fields. */
export type MessageContent = Pick<
  OutgoingMail,
  "from" | "replyTo" | "text" | "html" | "headers" | "attachments"
>;

const mailbox = z.object({ name: z.string(), address: z.string() });
const contentSchema = z.object({
  from: mailbox,
  replyTo: mailbox.nullable(),
  text: z.string(),
  html: z.string().nullable(),
  headers: z.record(z.string(), z.string()),
  attachments: z.array(
    z.object({
      filename: z.string(),
      content_type: z.string(),
      content: z.string(),
    }),
  ),
}) satisfies z.ZodType<MessageContent>;

/** What stands beside the sealed part in the clear. */
export type Envelope = Pick<
  MessageToStore,
  "id" | "keyId" | "sender" | "to" | "cc" | "bcc" | "subject"
>;

/** Bound to its envelope, so whoever can change a row cannot have the message sent to themselves. */
function contextOf(envelope: Envelope): string {
  const { id, keyId, sender, to, cc, bcc, subject } = envelope;
  return `message:${JSON.stringify([id, keyId, sender, to, cc, bcc, subject])}`;
}

export const sealContent = (
  box: SecretBox,
  envelope: Envelope,
  content: MessageContent,
): string => box.seal(JSON.stringify(content), contextOf(envelope));

export const openContent = (
  box: SecretBox,
  envelope: Envelope,
  sealed: string,
): MessageContent =>
  contentSchema.parse(JSON.parse(box.open(sealed, contextOf(envelope))));

/** Keyed, so a short code in a message cannot be guessed back from what is stored. */
export function createFingerprint(encryptionKey: Uint8Array) {
  const key = Buffer.from(
    hkdfSync("sha256", encryptionKey, "", "mailwicket/fingerprint/v1", 32),
  );
  return (value: unknown): Uint8Array =>
    createHmac("sha256", key).update(JSON.stringify(value)).digest();
}
