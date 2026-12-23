import { verify, X509Certificate } from "node:crypto";
import { z } from "zod";

/** docs.aws.amazon.com/sns/latest/dg/sns-message-and-json-formats.html */
export const SNS_TYPES = [
  "Notification",
  "SubscriptionConfirmation",
  "UnsubscribeConfirmation",
] as const;
export type SnsType = (typeof SNS_TYPES)[number];

/** Version 2 signs with SHA256. Version 1 signs with SHA1 and is refused, so the topic must be set to 2 (docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html). */
const SIGNATURE_VERSION = "2";
const CERTIFICATE_PATH = /^\/SimpleNotificationService-[A-Za-z0-9]{1,64}\.pem$/;

const messageSchema = z.object({
  Type: z.enum(SNS_TYPES),
  /** Its exact shape: the signed text has no lengths, so text of another field could be moved into a looser one. */
  MessageId: z.guid(),
  TopicArn: z.string(),
  Message: z.string(),
  Timestamp: z.iso.datetime(),
  SignatureVersion: z.literal(SIGNATURE_VERSION),
  Signature: z.base64(),
  SigningCertURL: z.url(),
  Subject: z.string().nullish(),
  SubscribeURL: z.url().optional(),
  Token: z.string().optional(),
});

export type SnsMessage = z.infer<typeof messageSchema>;

const CONFIRMATION_FIELDS = [
  "Message",
  "MessageId",
  "SubscribeURL",
  "Timestamp",
  "Token",
  "TopicArn",
  "Type",
] as const;

/** The fields each type signs, in the order they are signed. */
const SIGNED_FIELDS = {
  Notification: [
    "Message",
    "MessageId",
    "Subject",
    "Timestamp",
    "TopicArn",
    "Type",
  ],
  SubscriptionConfirmation: CONFIRMATION_FIELDS,
  UnsubscribeConfirmation: CONFIRMATION_FIELDS,
} as const satisfies Record<SnsType, readonly (keyof SnsMessage)[]>;

export function parseSnsMessage(body: string): SnsMessage | null {
  try {
    return messageSchema.parse(JSON.parse(body));
  } catch {
    return null;
  }
}

/** Whether an address is at Amazon SNS itself in this region, reached over HTTPS on its usual port. */
export function isAtSns(url: URL, region: string): boolean {
  return (
    url.origin === `https://sns.${region}.amazonaws.com` &&
    url.username === "" &&
    url.password === "" &&
    url.hash === ""
  );
}

export function certificateUrlOf(
  message: SnsMessage,
  region: string,
): URL | null {
  const url = new URL(message.SigningCertURL);
  const isCertificate =
    isAtSns(url, region) &&
    url.search === "" &&
    CERTIFICATE_PATH.test(url.pathname);
  return isCertificate ? url : null;
}

function signedTextOf(message: SnsMessage): string {
  let text = "";
  for (const field of SIGNED_FIELDS[message.Type]) {
    const value = message[field];
    if (value !== undefined && value !== null) text += `${field}\n${value}\n`;
  }
  return text;
}

export function isSignedBy(message: SnsMessage, certificate: string): boolean {
  try {
    const { publicKey } = new X509Certificate(certificate);
    const signature = Buffer.from(message.Signature, "base64");
    const signed = Buffer.from(signedTextOf(message));
    return verify("sha256", signed, publicKey, signature);
  } catch {
    return false;
  }
}
