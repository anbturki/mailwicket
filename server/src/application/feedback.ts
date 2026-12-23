import type { FeedbackInput, MessageDetail } from "../../../client/src/types";
import { EVENT_TYPE, PROVIDER_KIND } from "../constants";
import { AppError, found } from "../errors";
import { addressOf, isAmong } from "./addresses";
import type { FeedbackSource, Topic } from "./feedback-source";
import type { Feedback, KeyPaused, MailStore } from "./mail-store";

export interface FeedbackDeps {
  readonly store: MailStore;
  readonly source: FeedbackSource;
  readonly onKeyPaused: (paused: KeyPaused) => void;
}

const invalid = (param: string, detail: string) =>
  new AppError("invalid_request", { param, detail });

function reportedOf(message: MessageDetail, input: FeedbackInput): Feedback {
  const { type, bounce_kind } = input;
  const recipient = addressOf(input.recipient.trim());
  const all = [message.to, message.cc, message.bcc].flat();
  if (recipient === null || !isAmong(recipient, all)) {
    throw invalid(
      "recipient",
      "`recipient` is not one of this message's recipients.",
    );
  }
  if ((type === EVENT_TYPE.bounced) !== (bounce_kind !== undefined)) {
    throw invalid(
      "bounce_kind",
      "`bounce_kind` goes with `bounced`, and only with it.",
    );
  }
  if (message.sent_at === null) {
    throw invalid("id", "This message has not been handed to a provider.");
  }
  return {
    messageId: message.id,
    providerMessageId: null,
    type,
    recipient,
    bounceKind: bounce_kind ?? null,
    occurredAt: new Date(),
  };
}

export function createFeedbackIntake({
  store,
  source,
  onKeyPaused,
}: FeedbackDeps) {
  async function topicOf(providerName: string): Promise<Topic | null> {
    const provider = await store.provider(providerName);
    const settings = provider?.settings;
    if (settings?.kind !== PROVIDER_KIND.ses) return null;
    const { region, topic_arn } = settings;
    return topic_arn === null ? null : { region, topic_arn };
  }

  return {
    /** What a provider posted. Every refusal reads the same, so nothing can be learned from it about the providers here. */
    async receive(providerName: string, body: string): Promise<void> {
      const notification = await source.verified(body, () =>
        topicOf(providerName),
      );
      if (notification === null) throw new AppError("feedback_refused");
      if (notification.kind === "confirmation") return notification.confirm();
      const { id, feedback } = notification;
      const paused = await store.recordFeedback(providerName, id, feedback);
      paused.forEach(onKeyPaused);
    },

    /** What an admin learned about a message in another way. */
    async report(id: string, input: FeedbackInput): Promise<MessageDetail> {
      const message = found(await store.message(id, null), "message_not_found");
      const reported = [reportedOf(message, input)];
      const { provider } = message;
      const paused = await store.recordFeedback(provider, null, reported);
      paused.forEach(onKeyPaused);
      return found(await store.message(id, null), "message_not_found");
    },
  };
}

export type FeedbackIntake = ReturnType<typeof createFeedbackIntake>;
