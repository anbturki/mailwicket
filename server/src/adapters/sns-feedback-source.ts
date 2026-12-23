import type {
  FeedbackSource,
  Notification,
} from "../application/feedback-source";
import { AppError } from "../errors";
import { feedbackOfSesEvent } from "./ses-events";
import type { Fetch } from "./ses-mail-sender";
import { createCertificateSource } from "./sns-certificates";
import {
  certificateUrlOf,
  isAtSns,
  isSignedBy,
  parseSnsMessage,
  type SnsMessage,
} from "./sns-message";

/** Amazon repeats a notification for about an hour; an older one is somebody playing it back. */
const MAX_AGE_MS = 6 * 3_600_000;
const CONFIRM_TIMEOUT_MS = 10_000;

const isRecent = (message: SnsMessage) =>
  Math.abs(Date.now() - Date.parse(message.Timestamp)) <= MAX_AGE_MS;

/** SES events as Amazon SNS posts them. What a message says about itself is not believed until its signature is checked, and the certificate comes only from SNS's own host. */
export function createSnsFeedbackSource(fetch: Fetch): FeedbackSource {
  const certificates = createCertificateSource(fetch);

  async function isAuthentic(message: SnsMessage, region: string) {
    const url = certificateUrlOf(message, region);
    if (url === null) return false;
    const certificate = await certificates.certificateAt(url).catch((cause) => {
      throw new AppError("unavailable", { cause });
    });
    if (!isSignedBy(message, certificate)) return false;
    certificates.keep(url, certificate);
    return true;
  }

  async function confirm(url: URL): Promise<void> {
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS),
    }).catch((cause) => {
      throw new AppError("unavailable", { cause });
    });
    await response.body?.cancel();
    if (!response.ok) throw new AppError("unavailable");
  }

  function notificationOf(
    message: SnsMessage,
    region: string,
  ): Notification | null {
    if (message.Type === "SubscriptionConfirmation") {
      const url = URL.parse(message.SubscribeURL ?? "");
      if (url === null || !isAtSns(url, region)) return null;
      return { kind: "confirmation", confirm: () => confirm(url) };
    }
    const isEvent = message.Type === "Notification";
    const feedback = isEvent ? feedbackOfSesEvent(message.Message) : [];
    return { kind: "feedback", id: message.MessageId, feedback };
  }

  return {
    async verified(body, topicOf) {
      const message = parseSnsMessage(body);
      if (message === null || !isRecent(message)) return null;
      const topic = await topicOf();
      if (topic === null || topic.topic_arn !== message.TopicArn) return null;
      const { region } = topic;
      if (!(await isAuthentic(message, region))) return null;
      return notificationOf(message, region);
    },
  };
}
