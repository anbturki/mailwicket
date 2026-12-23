import { SEND_FAILURE, type SendFailure } from "../constants";
import { comparable, type Mailbox, mailboxOf } from "./addresses";
import { openContent, type SecretBox } from "./content";
import { type MailSender, type OutgoingMail, SendError } from "./mail-sender";
import type {
  ClaimedMessage,
  FailedAttempt,
  KeyPaused,
  MailStore,
  StoredProvider,
} from "./mail-store";

export interface DeliverySettings {
  readonly parallel: number;
  /** Longer than any attempt can take, so a message is never held by two. */
  readonly holdMs: number;
  readonly pollMs: number;
  readonly maxAttempts: number;
  readonly firstRetryMs: number;
}

export interface DeliveryDeps {
  readonly store: MailStore;
  readonly box: SecretBox;
  readonly settings: DeliverySettings;
  readonly senderFor: (provider: StoredProvider) => MailSender;
  readonly onAttemptFailed: (
    message: ClaimedMessage,
    attempt: FailedAttempt,
  ) => void;
  readonly onKeyPaused: (paused: KeyPaused) => void;
  readonly onError: (error: unknown) => void;
}

/** Each attempt that ends without an answer may have been a copy sent, so one more is all it gets. */
const MAX_UNCONFIRMED = 2;
const LONGEST_RETRY_MS = 3_600_000;
/** An outcome that is not recorded is a message sent twice, so a short database outage is waited out. */
const RECORD_RETRY_DELAYS_MS = [200, 1_000, 5_000] as const;

/** Doubles from the first wait up to an hour, half of it random, so messages that failed together do not all come back together. */
function retryDelayMs(attempts: number, firstMs: number): number {
  const step = Math.min(firstMs * 2 ** (attempts - 1), LONGEST_RETRY_MS);
  return Math.round(step / 2 + (Math.random() * step) / 2);
}

function retryAfter(
  { attempts, unconfirmed }: ClaimedMessage,
  failure: SendFailure,
  { maxAttempts, firstRetryMs }: DeliverySettings,
): number | null {
  const isUnconfirmed = failure === SEND_FAILURE.unconfirmed;
  if (isUnconfirmed && unconfirmed + 1 >= MAX_UNCONFIRMED) return null;
  return attempts >= maxAttempts ? null : retryDelayMs(attempts, firstRetryMs);
}

async function recorded<T>(record: () => Promise<T>): Promise<T> {
  for (const delay of RECORD_RETRY_DELAYS_MS) {
    try {
      return await record();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return record();
}

function mailboxes(fields: readonly string[]) {
  return fields.map((field) => {
    const mailbox = mailboxOf(field);
    if (mailbox === null) throw new Error("a stored address is not readable");
    return mailbox;
  });
}

function mailOf(
  box: SecretBox,
  message: ClaimedMessage,
  recipients: Pick<OutgoingMail, "to" | "cc" | "bcc">,
): OutgoingMail {
  const { id, sealedContent, subject } = message;
  try {
    const content = openContent(box, message, sealedContent ?? "");
    return { ...content, ...recipients, id, subject };
  } catch {
    throw new SendError(SEND_FAILURE.contentUnreadable, true);
  }
}

/** One attempt at one message, from the suppression check to the recorded outcome. */
function createAttempt(deps: DeliveryDeps) {
  const { store, settings } = deps;

  async function recordFailure(message: ClaimedMessage, error: unknown) {
    const known =
      error instanceof SendError
        ? error
        : new SendError(SEND_FAILURE.interrupted, false);
    if (known !== error) deps.onError(error);
    const { failure, refused, isPermanent } = known;
    const retryInMs = isPermanent
      ? null
      : retryAfter(message, failure, settings);
    const attempt = { failure, refused, retryInMs };
    deps.onAttemptFailed(message, attempt);
    return recorded(() => store.recordFailure(message, attempt));
  }

  return async function attempt(message: ClaimedMessage): Promise<void> {
    /** An attempt that took the whole server down is counted too, or it would be repeated for ever. */
    if (message.attempts > settings.maxAttempts) {
      const lost = { failure: SEND_FAILURE.interrupted, refused: [] };
      await store.recordFailure(message, { ...lost, retryInMs: null });
      return;
    }
    const all = {
      to: mailboxes(message.to),
      cc: mailboxes(message.cc),
      bcc: mailboxes(message.bcc),
    };
    const suppressed = await store.suppressedAmong(
      Object.values(all)
        .flat()
        .map(({ address }) => comparable(address)),
    );
    const kept = (list: readonly Mailbox[]) =>
      list.filter(({ address }) => !suppressed.has(comparable(address)));
    const skipped = [...suppressed];
    const to = kept(all.to);
    if (to.length === 0) return store.recordSuppressed(message, skipped);

    const recipients = { to, cc: kept(all.cc), bcc: kept(all.bcc) };
    const send = async () =>
      deps
        .senderFor(message.provider)
        .send(mailOf(deps.box, message, recipients));
    const paused = await send().then(
      (receipt) => recorded(() => store.recordSent(message, receipt, skipped)),
      (error) => recordFailure(message, error),
    );
    if (paused !== null) deps.onKeyPaused(paused);
  };
}

/** A wait that can be ended early. */
function createRest() {
  let end = () => {};
  return {
    begin(ms: number): Promise<void> {
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, ms);
      end = () => {
        clearTimeout(timer);
        resolve();
      };
      return promise;
    },
    end: () => end(),
  };
}

/** Takes due messages and sends up to `parallel` of them at a time. */
export function createDelivery(deps: DeliveryDeps) {
  const { store, settings } = deps;
  const attempt = createAttempt(deps);
  const running = new Map<ClaimedMessage, Promise<void>>();
  /** Half, so a provider that hangs leaves room for the others. */
  const perProvider = Math.ceil(settings.parallel / 2);
  let isStopping = false;
  const rest = createRest();

  function start(message: ClaimedMessage): void {
    const work = attempt(message)
      .catch(deps.onError)
      .finally(() => {
        running.delete(message);
        rest.end();
      });
    running.set(message, work);
  }

  async function startDue(): Promise<void> {
    const limit = settings.parallel - running.size;
    if (limit < 1) return;
    try {
      const due = await store.claimDue({
        limit,
        holdMs: settings.holdMs,
        perProvider,
        running: [...running.keys()],
      });
      due.forEach(start);
    } catch (error) {
      deps.onError(error);
    }
  }

  async function run(): Promise<void> {
    while (!isStopping) {
      /** Made before the queue is read, so a message accepted meanwhile is not waited past. */
      const rested = rest.begin(settings.pollMs);
      await startDue();
      await rested;
    }
  }

  const loop = run();
  return {
    wake: rest.end,
    /** Takes no new message and waits for the ones being sent. */
    async stop(): Promise<void> {
      isStopping = true;
      rest.end();
      await loop;
      await Promise.all(running.values());
    },
  };
}

export type Delivery = ReturnType<typeof createDelivery>;
