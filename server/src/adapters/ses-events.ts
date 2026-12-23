import { z } from "zod";
import type { Feedback } from "../application/mail-store";
import { BOUNCE_KIND, type BounceKind, EVENT_TYPE } from "../constants";
import { MESSAGE_TAG } from "./ses-mail-sender";

/** docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html. Opens and clicks are not recorded. */
const TYPE_OF: Readonly<Record<string, Feedback["type"]>> = {
  Send: EVENT_TYPE.sent,
  Delivery: EVENT_TYPE.delivered,
  DeliveryDelay: EVENT_TYPE.delayed,
  Bounce: EVENT_TYPE.bounced,
  Complaint: EVENT_TYPE.complained,
  Reject: EVENT_TYPE.failed,
  "Rendering Failure": EVENT_TYPE.failed,
};

const BOUNCE_KIND_OF: Readonly<Record<string, BounceKind>> = {
  Permanent: BOUNCE_KIND.hard,
  Transient: BOUNCE_KIND.soft,
};

/** Reports with these reasons are complaints by name only: no person marked the message as spam. */
const NOT_COMPLAINTS: readonly string[] = ["not-spam", "auth-failure"];

const recipients = z.array(z.object({ emailAddress: z.string().max(320) }));
const timestamp = z.iso.datetime();

const eventSchema = z.object({
  eventType: z.string(),
  mail: z.object({
    messageId: z.string().min(1).max(256),
    timestamp,
    tags: z.object({ [MESSAGE_TAG]: z.tuple([z.uuid()]) }),
  }),
  bounce: z
    .object({
      bounceType: z.string(),
      bouncedRecipients: recipients,
      timestamp,
    })
    .optional(),
  complaint: z
    .object({
      complainedRecipients: recipients,
      complaintFeedbackType: z.string().nullish(),
      timestamp,
    })
    .optional(),
  delivery: z
    .object({ recipients: z.array(z.string().max(320)), timestamp })
    .optional(),
  deliveryDelay: z
    .object({ delayedRecipients: recipients, timestamp })
    .optional(),
});

type SesEvent = z.infer<typeof eventSchema>;

/** SES lists everyone mailed at the domain a complaint came from, because most providers do not say who complained: with more than one, nobody is named here. */
function complainedOf(complaint: SesEvent["complaint"]) {
  const listed = complaint?.complainedRecipients;
  return listed !== undefined && listed.length > 1 ? [null] : undefined;
}

/** Who an event is about, and when it happened. `Send`, `Reject` and `Rendering Failure` are about the whole message. */
function aboutOf(event: SesEvent) {
  const { bounce, complaint, delivery, deliveryDelay, mail } = event;
  const listed =
    bounce?.bouncedRecipients ??
    complaint?.complainedRecipients ??
    deliveryDelay?.delayedRecipients;
  const named =
    listed?.map(({ emailAddress }) => emailAddress) ?? delivery?.recipients;
  const { timestamp: at } =
    bounce ?? complaint ?? delivery ?? deliveryDelay ?? mail;
  const about = complainedOf(complaint) ?? named ?? [null];
  return { recipients: about, at: new Date(at) };
}

/** Nothing for an event of mail that was not sent from here, or one that is not recorded. */
export function feedbackOfSesEvent(text: string): readonly Feedback[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const { data: event } = eventSchema.safeParse(json);
  const type = event && TYPE_OF[event.eventType];
  if (event === undefined || type === undefined) return [];
  const reason = event.complaint?.complaintFeedbackType ?? "";
  if (NOT_COMPLAINTS.includes(reason)) return [];
  const { recipients: about, at } = aboutOf(event);
  const bounceKind =
    event.bounce === undefined
      ? null
      : (BOUNCE_KIND_OF[event.bounce.bounceType] ?? BOUNCE_KIND.undetermined);
  return about.map((recipient) => ({
    messageId: event.mail.tags[MESSAGE_TAG][0],
    providerMessageId: event.mail.messageId,
    type,
    recipient,
    bounceKind,
    occurredAt: at,
  }));
}
