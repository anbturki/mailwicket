import type { Message, MessageInput } from "../../../client/src/types";
import { AppError, found } from "../errors";
import {
  comparable,
  isAllowedSender,
  type Mailbox,
  mailboxOf,
} from "./addresses";
import { type SecretBox, sealContent } from "./content";
import type {
  AcceptOutcome,
  CallerKey,
  MailStore,
  MessageToStore,
} from "./mail-store";
import { checkRecipientCount, checkSubject } from "./message-rules";
import { renderTemplate } from "./templates";

export interface OutboxDeps {
  readonly store: MailStore;
  readonly box: SecretBox;
  readonly fingerprintOf: (value: unknown) => Uint8Array;
  readonly newId: () => string;
  /** Tells the delivery loop there is something to do. */
  readonly onAccepted: () => void;
}

function mailbox(param: string, text: string): Mailbox {
  const read = mailboxOf(text);
  if (read !== null) return read;
  throw new AppError("invalid_request", {
    param,
    detail: `\`${param}\` is one address: \`you@example.com\` or \`Your Name <you@example.com>\`.`,
  });
}

/** Each address once, `to` before `cc` before `bcc`. */
function recipientsOf(input: MessageInput) {
  const seen = new Set<string>();
  const unique = (param: string, given: readonly string[]) => {
    const kept: string[] = [];
    for (const [index, text] of given.entries()) {
      const { name, address } = mailbox(`${param}.${index}`, text);
      if (seen.has(comparable(address))) continue;
      seen.add(comparable(address));
      kept.push(name === "" ? address : `${name} <${address}>`);
    }
    return kept;
  };
  const to = typeof input.to === "string" ? [input.to] : input.to;
  const recipients = {
    to: unique("to", to),
    cc: unique("cc", input.cc ?? []),
    bcc: unique("bcc", input.bcc ?? []),
  };
  checkRecipientCount(seen.size);
  return recipients;
}

async function writtenOf(input: MessageInput, store: MailStore) {
  const { template, subject, text, html } = input;
  if (template === undefined) {
    if (subject === undefined || text === undefined) {
      throw new AppError("invalid_request", {
        param: subject === undefined ? "subject" : "text",
        detail: "A message without a template needs `subject` and `text`.",
      });
    }
    return { subject, text, html: html ?? null, template: null };
  }
  if ([subject, text, html].some((part) => part !== undefined)) {
    throw new AppError("invalid_request", {
      param: "template",
      detail: "A message with a template takes its subject and bodies from it.",
    });
  }
  const saved = found(
    await store.template(template.name, template.version ?? null),
    "template_not_found",
  );
  const { name, version } = saved;
  const rendered = renderTemplate(saved, template.values ?? {});
  return { ...rendered, template: { name, version } };
}

function refusalOf(
  outcome: Exclude<AcceptOutcome, { readonly message: Message }>,
): AppError {
  switch (outcome.kind) {
    case "reused":
      return new AppError("idempotency_key_reused");
    case "paused":
      return new AppError("key_paused");
    case "ended":
      return new AppError("invalid_api_key");
    case "over_limit": {
      const { retryAfterSeconds } = outcome;
      return new AppError("sending_limit_reached", { retryAfterSeconds });
    }
  }
}

export function createOutbox(deps: OutboxDeps) {
  async function toStore(
    key: CallerKey,
    input: MessageInput,
    idempotencyKey: string | null,
  ): Promise<MessageToStore> {
    const from = mailbox("from", input.from);
    if (!isAllowedSender(from.address, key.allowedSenders)) {
      throw new AppError("sender_not_allowed", { param: "from" });
    }
    const recipients = recipientsOf(input);
    const { reply_to } = input;
    const replyTo =
      reply_to === undefined ? null : mailbox("reply_to", reply_to);
    const written = await writtenOf(input, deps.store);
    const { subject, text, html, template } = written;
    checkSubject(subject);

    const headers = { ...input.headers };
    const attachments = input.attachments ?? [];
    const content = { from, replyTo, text, html, headers, attachments };
    const envelope = {
      ...recipients,
      id: deps.newId(),
      keyId: key.id,
      sender: from.address,
      subject,
    };
    return {
      ...envelope,
      template,
      sealedContent: sealContent(deps.box, envelope, content),
      idempotencyKey,
      fingerprint: idempotencyKey === null ? null : deps.fingerprintOf(input),
    };
  }

  return {
    /** Checks a message and writes it out, ready to be queued. */
    prepare: toStore,
    /** Queues a message, or answers the one its idempotency key already queued. */
    async accept(message: MessageToStore): Promise<Accepted> {
      const outcome = await deps.store.accept(message);
      if (!("message" in outcome)) throw refusalOf(outcome);
      const isReplay = outcome.kind === "replayed";
      if (!isReplay) deps.onAccepted();
      return { message: outcome.message, isReplay };
    },
  };
}

export interface Accepted {
  readonly message: Message;
  readonly isReplay: boolean;
}

export type Outbox = ReturnType<typeof createOutbox>;
