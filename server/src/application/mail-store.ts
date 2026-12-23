import type {
  Message,
  MessageDetail,
  Page,
  SendingKey,
  SendingKeyInput,
  SendingLimit,
  Suppression,
  Template,
  TemplateInput,
} from "../../../client/src/types";
import type {
  BounceKind,
  EVENT_TYPE,
  FeedbackType,
  PauseReason,
  ProviderKind,
  SendFailure,
  SesRegion,
  SmtpSecurity,
} from "../constants";
import type { SendReceipt } from "./mail-sender";

export interface PageRequest {
  readonly limit: number;
  readonly after: string | null;
}

export interface SmtpSettings {
  readonly kind: Extract<ProviderKind, "smtp">;
  readonly host: string;
  readonly port: number;
  readonly security: SmtpSecurity;
  readonly username: string | null;
}

export interface SesSettings {
  readonly kind: Extract<ProviderKind, "ses">;
  readonly region: SesRegion;
  readonly access_key_id: string;
  readonly configuration_set: string | null;
  readonly topic_arn: string | null;
}

export type ProviderSettings = SmtpSettings | SesSettings;

export interface StoredProvider {
  readonly name: string;
  readonly settings: ProviderSettings;
  /** Sealed even when there is no secret, so a row written by somebody else does not open. */
  readonly sealed_secret: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export type ProviderToStore = Pick<
  StoredProvider,
  "name" | "settings" | "sealed_secret"
>;

export interface KeyToStore
  extends Omit<Required<SendingKeyInput>, "allowed_senders"> {
  readonly id: string;
  readonly hash: Uint8Array;
  readonly hint: string;
  readonly allowed_senders: readonly string[];
}

export interface KeyChange {
  readonly name?: string;
  readonly provider?: string;
  readonly allowed_senders?: readonly string[];
  readonly limit?: SendingLimit;
  readonly expires_at?: string | null;
  readonly paused?: boolean;
}

/** What a request may do, read from its key. */
export interface CallerKey {
  readonly id: string;
  readonly allowedSenders: readonly string[];
}

export interface MessageToStore {
  readonly id: string;
  readonly keyId: string;
  readonly sender: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly template: Message["template"];
  readonly sealedContent: string;
  readonly idempotencyKey: string | null;
  readonly fingerprint: Uint8Array | null;
}

export type AcceptOutcome =
  | { readonly kind: "accepted" | "replayed"; readonly message: Message }
  | { readonly kind: "reused" }
  | { readonly kind: "paused" }
  | { readonly kind: "ended" }
  | { readonly kind: "over_limit"; readonly retryAfterSeconds: number };

/** A message one attempt holds, until its time runs out. */
export interface ClaimedMessage {
  readonly id: string;
  readonly claim: string;
  readonly keyId: string;
  readonly attempts: number;
  /** Earlier attempts that ended without the provider's answer. */
  readonly unconfirmed: number;
  readonly sender: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly sealedContent: string | null;
  readonly provider: StoredProvider;
}

export interface ClaimRequest {
  readonly limit: number;
  readonly holdMs: number;
  readonly perProvider: number;
  readonly running: readonly ClaimedMessage[];
}

export interface FailedAttempt {
  readonly failure: SendFailure;
  readonly refused: SendReceipt["refused"];
  /** `null` gives the message up. */
  readonly retryInMs: number | null;
}

/** One thing a provider reported. */
export interface Feedback {
  /** Our own id, as the provider handed it back. */
  readonly messageId: string;
  readonly providerMessageId: string | null;
  /** `sent` when the provider only says it took the message. */
  readonly type: FeedbackType | typeof EVENT_TYPE.sent;
  readonly recipient: string | null;
  readonly bounceKind: BounceKind | null;
  readonly occurredAt: Date;
}

export interface KeyPaused {
  readonly keyId: string;
  readonly reason: PauseReason;
}

export type CancelOutcome = Message | "missing" | "too_late";

export interface MailStore {
  isReady(): Promise<boolean>;

  saveProvider(provider: ProviderToStore): Promise<StoredProvider>;
  provider(name: string): Promise<StoredProvider | null>;
  providers(page: PageRequest): Promise<Page<StoredProvider>>;
  /** `in_use` while a key that is not revoked names it. */
  deleteProvider(name: string): Promise<"deleted" | "missing" | "in_use">;

  callerOf(hash: Uint8Array): Promise<CallerKey | null>;
  createKey(key: KeyToStore): Promise<SendingKey>;
  key(id: string): Promise<SendingKey | null>;
  keys(page: PageRequest): Promise<Page<SendingKey>>;
  changeKey(id: string, change: KeyChange): Promise<SendingKey | null>;
  /** Ends the key and cancels its waiting messages. */
  revokeKey(id: string): Promise<SendingKey | null>;

  saveTemplate(name: string, template: TemplateInput): Promise<Template>;
  /** The newest version when `version` is `null`. */
  template(name: string, version: number | null): Promise<Template | null>;
  templates(page: PageRequest): Promise<Page<Template>>;
  deleteTemplate(name: string): Promise<boolean>;

  /** Checks the key's limit and the idempotency key and queues the message, all or nothing. */
  accept(message: MessageToStore): Promise<AcceptOutcome>;
  /** `keyId` limits the answer to one key's messages. */
  message(id: string, keyId: string | null): Promise<MessageDetail | null>;
  messages(page: PageRequest, keyId: string | null): Promise<Page<Message>>;
  cancel(id: string, keyId: string): Promise<CancelOutcome>;

  /**
   * Takes due messages, each with its key's provider as it is now,
   * for `holdMs`. One whose earlier attempt was lost is due again. Keys take
   * turns, and no provider gets more than `perProvider` with the ones in
   * `running`, which are not taken again: one may be sent and not recorded yet.
   */
  claimDue(request: ClaimRequest): Promise<readonly ClaimedMessage[]>;
  suppressedAmong(addresses: readonly string[]): Promise<ReadonlySet<string>>;
  /** An attempt that no longer holds the message changes nothing with its outcome. */
  recordSent(
    message: ClaimedMessage,
    receipt: SendReceipt,
    skipped: readonly string[],
  ): Promise<KeyPaused | null>;
  recordFailure(
    message: ClaimedMessage,
    attempt: FailedAttempt,
  ): Promise<KeyPaused | null>;
  recordSuppressed(
    message: ClaimedMessage,
    skipped: readonly string[],
  ): Promise<void>;

  /** Records what a provider reported, once per notice, and suppresses who must not be mailed again. */
  recordFeedback(
    provider: string,
    noticeId: string | null,
    feedback: readonly Feedback[],
  ): Promise<readonly KeyPaused[]>;

  suppression(address: string): Promise<Suppression | null>;
  suppressions(page: PageRequest): Promise<Page<Suppression>>;
  addSuppression(address: string): Promise<Suppression>;
  /** `false` when it was not suppressed. */
  removeSuppression(address: string): Promise<boolean>;

  /** Deletes finished messages and notices past their time; answers how many messages went. */
  purge(retentionDays: number): Promise<number>;
}
