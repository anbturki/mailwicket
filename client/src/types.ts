import type {
  BounceKind,
  EventType,
  FeedbackType,
  LimitWindow,
  MessageHeader,
  MessageStatus,
  PauseReason,
  ProviderKind,
  SendFailure,
  SmtpSecurity,
  SuppressionReason,
  VariableType,
} from "./closed-sets.js";

export interface Page<T> {
  readonly data: readonly T[];
  /** `null` on the last page. */
  readonly next_cursor: string | null;
}

export type TemplateValues = Readonly<Record<string, string | number>>;

export interface Attachment {
  readonly filename: string;
  /** `type/subtype`, such as `application/pdf`. */
  readonly content_type: string;
  /** Base64, padded. */
  readonly content: string;
}

export interface MessageInput {
  /** `you@example.com` or `Your Name <you@example.com>`, one the key may use. */
  readonly from: string;
  readonly to: string | readonly string[];
  readonly cc?: readonly string[];
  readonly bcc?: readonly string[];
  readonly reply_to?: string;
  /** Required without a template, refused with one. */
  readonly subject?: string;
  /** Required without a template, refused with one. */
  readonly text?: string;
  readonly html?: string;
  readonly template?: {
    readonly name: string;
    /** The newest one when left out. */
    readonly version?: number;
    readonly values?: TemplateValues;
  };
  readonly headers?: Readonly<Partial<Record<MessageHeader, string>>>;
  readonly attachments?: readonly Attachment[];
}

export interface Message {
  readonly id: string;
  readonly key_id: string;
  readonly provider: string;
  readonly status: MessageStatus;
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly template: { readonly name: string; readonly version: number } | null;
  readonly attempts: number;
  readonly last_failure: SendFailure | null;
  /** The provider's own id for the message. */
  readonly provider_message_id: string | null;
  readonly created_at: string;
  readonly next_attempt_at: string | null;
  readonly sent_at: string | null;
}

export interface MessageEvent {
  readonly id: string;
  readonly type: EventType;
  readonly recipient: string | null;
  readonly bounce_kind: BounceKind | null;
  readonly occurred_at: string;
}

export interface MessageDetail extends Message {
  /** Oldest first. */
  readonly events: readonly MessageEvent[];
}

export interface SendingLimit {
  readonly recipients: number;
  readonly per: LimitWindow;
}

export interface SendingKey {
  readonly id: string;
  readonly name: string;
  /** The last characters of the key. */
  readonly hint: string;
  /** `null` once the key is revoked and its provider deleted. */
  readonly provider: string | null;
  /** `you@example.com`, or `*@example.com` for every address of a domain. */
  readonly allowed_senders: readonly string[];
  readonly limit: SendingLimit;
  /** Recipients accepted in the current hour or day, in UTC. */
  readonly used: number;
  readonly paused: PauseReason | null;
  readonly created_at: string;
  readonly expires_at: string | null;
  readonly revoked_at: string | null;
}

export interface SendingKeyInput {
  readonly name: string;
  readonly provider: string;
  readonly allowed_senders: readonly string[];
  readonly limit: SendingLimit;
  readonly expires_at?: string | null;
}

export interface SendingKeyChange extends Partial<SendingKeyInput> {
  /** `false` lets a paused key send again. */
  readonly paused?: boolean;
}

export interface NewSendingKey extends SendingKey {
  /** Shown once. */
  readonly key: string;
}

export interface SmtpProviderInput {
  readonly kind: Extract<ProviderKind, "smtp">;
  readonly host: string;
  readonly port: number;
  readonly security: SmtpSecurity;
  readonly username?: string;
  /** Left out, the saved one is kept while the rest of the provider is unchanged. */
  readonly password?: string;
}

export interface SesProviderInput {
  readonly kind: Extract<ProviderKind, "ses">;
  readonly region: string;
  readonly access_key_id: string;
  /** Left out, the saved one is kept while the region and the access key id are unchanged. */
  readonly secret_access_key?: string;
  /** The SES configuration set that publishes delivery events. */
  readonly configuration_set?: string;
  /** The Amazon SNS topic those events go to. */
  readonly topic_arn?: string;
}

export type ProviderInput = SmtpProviderInput | SesProviderInput;

interface SavedProvider {
  readonly name: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** A provider as it is shown: never its password or secret. */
export type Provider = SavedProvider &
  (
    | (Omit<SmtpProviderInput, "password" | "username"> & {
        readonly username: string | null;
        readonly has_password: boolean;
      })
    | (Omit<
        SesProviderInput,
        "secret_access_key" | "configuration_set" | "topic_arn"
      > & {
        readonly configuration_set: string | null;
        readonly topic_arn: string | null;
      })
  );

export interface TemplateVariable {
  readonly name: string;
  readonly type: VariableType;
  /** Used when a message gives no value; without one, the value is required. */
  readonly default?: string | number;
}

export interface TemplateInput {
  readonly subject: string;
  readonly text: string;
  readonly html?: string | null;
  readonly variables?: readonly TemplateVariable[];
}

export interface Template {
  readonly name: string;
  readonly version: number;
  readonly subject: string;
  readonly text: string;
  readonly html: string | null;
  readonly variables: readonly TemplateVariable[];
  readonly created_at: string;
}

export interface RenderedTemplate {
  readonly subject: string;
  readonly text: string;
  readonly html: string | null;
}

export interface Suppression {
  readonly address: string;
  readonly reason: SuppressionReason;
  /** The message whose bounce or complaint added it. */
  readonly message_id: string | null;
  readonly created_at: string;
}

/** What your provider told you about a message, for a provider that does not report here itself. */
export interface FeedbackInput {
  readonly type: FeedbackType;
  readonly recipient: string;
  /** Required for `bounced`. */
  readonly bounce_kind?: BounceKind;
}
