export const PROVIDER_KINDS = ["smtp", "ses"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];
export const PROVIDER_KIND = {
  smtp: "smtp",
  ses: "ses",
} as const satisfies Record<ProviderKind, ProviderKind>;

/** `starttls` is required, never only offered. `none` is for a host the server's owner listed as private. */
export const SMTP_SECURITIES = ["starttls", "tls", "none"] as const;
export type SmtpSecurity = (typeof SMTP_SECURITIES)[number];
export const SMTP_SECURITY = {
  starttls: "starttls",
  tls: "tls",
  none: "none",
} as const satisfies Record<SmtpSecurity, SmtpSecurity>;

export const LIMIT_WINDOWS = ["hour", "day"] as const;
export type LimitWindow = (typeof LIMIT_WINDOWS)[number];

/**
 * `queued` waits for its next attempt, `sending` is being handed over, `sent`
 * was accepted by the provider. The rest is what the provider reported since,
 * except `suppressed`: every `to` address was on the suppression list.
 */
export const MESSAGE_STATUSES = [
  "queued",
  "sending",
  "sent",
  "delayed",
  "delivered",
  "bounced",
  "complained",
  "failed",
  "suppressed",
  "canceled",
] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export const MESSAGE_STATUS = {
  queued: "queued",
  sending: "sending",
  sent: "sent",
  delayed: "delayed",
  delivered: "delivered",
  bounced: "bounced",
  complained: "complained",
  failed: "failed",
  suppressed: "suppressed",
  canceled: "canceled",
} as const satisfies Record<MessageStatus, MessageStatus>;

/** What a provider can report after it accepted a message. */
export const FEEDBACK_TYPES = [
  "delayed",
  "delivered",
  "bounced",
  "complained",
  "failed",
] as const satisfies readonly MessageStatus[];
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

export const EVENT_TYPES = [
  "queued",
  "sent",
  ...FEEDBACK_TYPES,
  "suppressed",
  "canceled",
] as const satisfies readonly MessageStatus[];
export type EventType = (typeof EVENT_TYPES)[number];
export const EVENT_TYPE = {
  queued: "queued",
  sent: "sent",
  delayed: "delayed",
  delivered: "delivered",
  bounced: "bounced",
  complained: "complained",
  failed: "failed",
  suppressed: "suppressed",
  canceled: "canceled",
} as const satisfies Record<EventType, EventType>;

/** `hard` will repeat, `soft` may pass later, `undetermined` the provider could not tell. */
export const BOUNCE_KINDS = ["hard", "soft", "undetermined"] as const;
export type BounceKind = (typeof BOUNCE_KINDS)[number];
export const BOUNCE_KIND = {
  hard: "hard",
  soft: "soft",
  undetermined: "undetermined",
} as const satisfies Record<BounceKind, BounceKind>;

export const SUPPRESSION_REASONS = [
  "hard_bounce",
  "complaint",
  "manual",
] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];
export const SUPPRESSION_REASON = {
  hardBounce: "hard_bounce",
  complaint: "complaint",
  manual: "manual",
} as const satisfies Record<string, SuppressionReason>;

/** Why the server paused a key: too much of its mail bounced or was marked as spam, or an admin did it. */
export const PAUSE_REASONS = ["bounces", "complaints", "admin"] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];
export const PAUSE_REASON = {
  bounces: "bounces",
  complaints: "complaints",
  admin: "admin",
} as const satisfies Record<PauseReason, PauseReason>;

/** Why the last attempt did not go through. */
export const SEND_FAILURES = [
  "unreachable",
  "timeout",
  "address_refused",
  "tls_failed",
  "login_refused",
  "busy",
  "refused",
  "content_unreadable",
  "interrupted",
  "unconfirmed",
] as const;
export type SendFailure = (typeof SEND_FAILURES)[number];
export const SEND_FAILURE = {
  unreachable: "unreachable",
  timeout: "timeout",
  addressRefused: "address_refused",
  tlsFailed: "tls_failed",
  loginRefused: "login_refused",
  busy: "busy",
  refused: "refused",
  contentUnreadable: "content_unreadable",
  interrupted: "interrupted",
  unconfirmed: "unconfirmed",
} as const satisfies Record<string, SendFailure>;

export const VARIABLE_TYPES = ["text", "number", "url"] as const;
export type VariableType = (typeof VARIABLE_TYPES)[number];
export const VARIABLE_TYPE = {
  text: "text",
  number: "number",
  url: "url",
} as const satisfies Record<VariableType, VariableType>;

/** The headers a message may set. Others are refused: some providers take orders from `X-` headers, extra recipients included. */
export const MESSAGE_HEADERS = [
  "In-Reply-To",
  "References",
  "List-Id",
  "List-Unsubscribe",
  "List-Unsubscribe-Post",
  "Auto-Submitted",
  "X-Entity-Ref-ID",
] as const;
export type MessageHeader = (typeof MESSAGE_HEADERS)[number];
