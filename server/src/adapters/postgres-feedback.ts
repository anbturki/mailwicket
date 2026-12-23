import { z } from "zod";
import {
  comparable,
  compareAddresses,
  isAmong,
} from "../application/addresses";
import type { Feedback, KeyPaused, MailStore } from "../application/mail-store";
import {
  BOUNCE_KIND,
  EVENT_TYPE,
  MESSAGE_STATUS,
  MESSAGE_STATUSES,
  type MessageStatus,
  SUPPRESSION_REASON,
  type SuppressionReason,
} from "../constants";
import type { Database, Query } from "./postgres-database";
import { appendEvents } from "./postgres-events";
import { lockKey, pauseIfHarmful } from "./postgres-key-pause";
import { readOne } from "./postgres-rows";
import { suppress } from "./postgres-suppressions";

const REMEMBER = `
  insert into mail.notices (provider, id) values ($1, $2)
  on conflict do nothing returning 1`;

const KEY_OF = `
  select m.key_id from mail.messages m where m.id = $1 and m.provider = $2`;

const MESSAGE = `
  select m.status, m."to" || m.cc || m.bcc as recipients, m.sent_at is null as is_unsent
  from mail.messages m where m.id = $1 for no key update`;

/** A report proves the provider took the message, so it is not sent again: an attempt still running keeps its claim, to add what it knows. */
const RECORD = `
  update mail.messages m
  set status = $2, sent_at = coalesce(m.sent_at, $3),
      provider_message_id = coalesce(m.provider_message_id, $4),
      next_attempt_at = null, sealed_content = null, last_failure = null
  where m.id = $1`;

const messageRow = z.object({
  status: z.enum(MESSAGE_STATUSES),
  recipients: z.array(z.string()),
  is_unsent: z.boolean(),
});

/** With several recipients the message shows the worst that was reported. */
const RANK: Partial<Record<MessageStatus, number>> = {
  [MESSAGE_STATUS.sent]: 1,
  [MESSAGE_STATUS.delayed]: 2,
  [MESSAGE_STATUS.delivered]: 3,
  [MESSAGE_STATUS.failed]: 4,
  [MESSAGE_STATUS.bounced]: 5,
  [MESSAGE_STATUS.complained]: 6,
};

function statusAfter(
  message: z.infer<typeof messageRow>,
  reported: MessageStatus,
): MessageStatus {
  const { status, is_unsent } = message;
  if (is_unsent) return reported;
  return (RANK[reported] ?? 0) > (RANK[status] ?? 0) ? reported : status;
}

function suppressionReasonOf(feedback: Feedback): SuppressionReason | null {
  if (feedback.type === EVENT_TYPE.complained) {
    return SUPPRESSION_REASON.complaint;
  }
  const isHardBounce =
    feedback.type === EVENT_TYPE.bounced &&
    feedback.bounceKind === BOUNCE_KIND.hard;
  return isHardBounce ? SUPPRESSION_REASON.hardBounce : null;
}

async function recordOne(
  sql: Query,
  provider: string,
  feedback: Feedback,
  autoPause: boolean,
): Promise<KeyPaused | null> {
  const { messageId, recipient, type, occurredAt, bounceKind } = feedback;
  const [owner] = await sql.query(KEY_OF, [messageId, provider]);
  if (owner === undefined) return null;
  const keyId = String(owner.key_id);
  await lockKey(sql, keyId);
  const message = await readOne(sql, messageRow, MESSAGE, [messageId]);
  if (message === null) return null;

  await sql.query(RECORD, [
    messageId,
    statusAfter(message, type),
    occurredAt,
    feedback.providerMessageId,
  ]);
  const events = [];
  if (message.is_unsent) events.push({ type: EVENT_TYPE.sent, occurredAt });
  if (type !== EVENT_TYPE.sent) {
    events.push({ type, recipient, bounceKind, occurredAt });
  }
  await appendEvents(sql, messageId, events);

  const reason = suppressionReasonOf(feedback);
  if (reason === null) return null;
  if (recipient !== null && isAmong(recipient, message.recipients)) {
    await suppress(sql, comparable(recipient), reason, messageId);
  }
  return autoPause ? pauseIfHarmful(sql, keyId) : null;
}

/** Suppressions are written in one order everywhere, so two reports never wait for each other. */
const inLockOrder = (feedback: readonly Feedback[]) =>
  feedback.toSorted((a, b) =>
    compareAddresses(a.recipient ?? "", b.recipient ?? ""),
  );

type FeedbackStore = Pick<MailStore, "recordFeedback">;

export function createPostgresFeedback(
  database: Database,
  { autoPause }: { readonly autoPause: boolean },
): FeedbackStore {
  return {
    recordFeedback: (provider, noticeId, feedback) =>
      database.transaction(async (sql) => {
        if (noticeId !== null) {
          const isNew = await sql.query(REMEMBER, [provider, noticeId]);
          if (isNew.length === 0) return [];
        }
        const paused: KeyPaused[] = [];
        for (const one of inLockOrder(feedback)) {
          const result = await recordOne(sql, provider, one, autoPause);
          if (result !== null) paused.push(result);
        }
        return paused;
      }),
  };
}
