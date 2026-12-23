import { PROVIDER_KIND } from "../../client/src/closed-sets";

export * from "../../client/src/closed-sets";

export const DATABASE_SCHEMA = "mail";

export const SENDING_KEY_PREFIX = "mlw_";
export const KEY_HINT_LENGTH = 4;

export const PAGE_LIMIT = { default: 20, maximum: 100 } as const;

export const LOOPBACK_HOSTS: readonly string[] = [
  "localhost",
  "127.0.0.1",
  "[::1]",
];

/** Where Amazon SES v2 answers (docs.aws.amazon.com/general/latest/gr/ses.html), China left out: its hosts end otherwise. */
export const SES_REGIONS = [
  "af-south-1",
  "ap-east-2",
  "ap-northeast-1",
  "ap-northeast-2",
  "ap-northeast-3",
  "ap-south-1",
  "ap-south-2",
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-southeast-3",
  "ap-southeast-4",
  "ap-southeast-5",
  "ap-southeast-6",
  "ap-southeast-7",
  "ca-central-1",
  "ca-west-1",
  "eu-central-1",
  "eu-central-2",
  "eu-north-1",
  "eu-south-1",
  "eu-south-2",
  "eu-west-1",
  "eu-west-2",
  "eu-west-3",
  "il-central-1",
  "me-south-1",
  "mx-central-1",
  "sa-east-1",
  "us-east-1",
  "us-east-2",
  "us-gov-east-1",
  "us-gov-west-1",
  "us-west-1",
  "us-west-2",
] as const;
export type SesRegion = (typeof SES_REGIONS)[number];

/** Where Amazon SNS posts the events of an SES provider. */
export const FEEDBACK_PATH = `/v1/feedback/${PROVIDER_KIND.ses}`;

/** What one message may hold. SES takes 50 recipients; a line is at most 998 characters (RFC 5322 section 2.1.1); SES takes 870 for a header of ours (API_MessageHeader). */
export const MESSAGE_LIMITS = {
  recipients: 50,
  attachments: 32,
  subjectLength: 998,
  headerLength: 870,
  nameLength: 128,
  filenameLength: 255,
} as const;

export const TEMPLATE_LIMITS = {
  bytes: 512 * 1_024,
  subjectLength: MESSAGE_LIMITS.subjectLength,
  variables: 100,
  textValueLength: 100_000,
  /** A value may stand in many places, so the result is bounded too. */
  renderedLength: 2_000_000,
} as const;

/**
 * A key is paused when, over a day, this share of its recipients bounced
 * hard or complained: the shares at which Amazon SES may pause an account
 * (docs.aws.amazon.com/ses/latest/dg/reputationdashboardmessages.html), once
 * there are enough of them to mean something.
 */
export const PAUSE_RULES = {
  windowHours: 24,
  bounces: { share: 0.1, minimum: 10 },
  complaints: { share: 0.005, minimum: 3 },
} as const;
