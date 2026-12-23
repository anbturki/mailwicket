import { z } from "zod";
import type { Mailbox } from "../application/addresses";
import {
  type MailSender,
  type OutgoingMail,
  SendError,
} from "../application/mail-sender";
import type { SesSettings } from "../application/mail-store";
import { SEND_FAILURE } from "../constants";
import { awsHeadersOf } from "./aws-signature";
import { readCapped } from "./capped-body";

/** Our id for the message, which SES hands back with every event about it. */
export const MESSAGE_TAG = "mailwicket-message";

export type Fetch = (url: URL, init: RequestInit) => Promise<Response>;

export interface SesSenderSettings {
  readonly provider: SesSettings;
  readonly secretAccessKey: string;
  readonly timeoutMs: number;
  readonly fetch: Fetch;
}

const SEND_PATH = "/v2/email/outbound-emails";
const ACCOUNT_PATH = "/v2/email/account";
const MAX_ANSWER_BYTES = 65_536;

/** SendEmail refuses these again however often they are sent (docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html, Errors). */
const PERMANENT_ERRORS: readonly string[] = [
  "MessageRejected",
  "BadRequestException",
  "MailFromDomainNotVerifiedException",
];
const ACCESS_DENIED = "AccessDeniedException";
/** Bun's names for a request that never left: no such host, no connection, or a certificate that is not right. */
const NEVER_LEFT =
  /^(ConnectionRefused|FailedToOpenSocket|ENOTFOUND|EAI_AGAIN)$|CERT|VERIFY/;
const THROTTLED = 429;
const FIRST_SERVER_ERROR = 500;

const answerSchema = z.object({ MessageId: z.string().min(1).max(256) });

const utf8 = (text: string) => ({ Data: text, Charset: "UTF-8" });
const isAscii = (text: string) => /^[\x20-\x7e]*$/.test(text);

/** A name outside ASCII is written as encoded words of at most 75 characters (RFC 2047 section 2), never cutting a character in two. */
function encodedName(name: string): string {
  const words: string[] = [];
  let chunk = "";
  for (const character of name) {
    if (Buffer.byteLength(chunk + character) > 42) {
      words.push(chunk);
      chunk = "";
    }
    chunk += character;
  }
  return [...words, chunk]
    .map((word) => `=?UTF-8?B?${Buffer.from(word).toString("base64")}?=`)
    .join(" ");
}

function fieldOf({ name, address }: Mailbox): string {
  if (name === "") return address;
  return `${isAscii(name) ? `"${name}"` : encodedName(name)} <${address}>`;
}

const bare = (mailboxes: readonly Mailbox[]) =>
  mailboxes.map(({ address }) => address);

/** `Simple` content: SES writes the MIME message itself. */
function requestOf(mail: OutgoingMail, provider: SesSettings) {
  const headers = Object.entries(mail.headers);
  return {
    FromEmailAddress: fieldOf(mail.from),
    Destination: {
      ToAddresses: bare(mail.to),
      CcAddresses: bare(mail.cc),
      BccAddresses: bare(mail.bcc),
    },
    ReplyToAddresses: mail.replyTo ? [fieldOf(mail.replyTo)] : [],
    Content: {
      Simple: {
        Subject: utf8(mail.subject),
        Body: {
          Text: utf8(mail.text),
          Html: mail.html === null ? undefined : utf8(mail.html),
        },
        Headers: headers.map(([Name, Value]) => ({ Name, Value })),
        Attachments: mail.attachments.map((file) => ({
          FileName: file.filename,
          ContentType: file.content_type,
          RawContent: file.content,
          ContentDisposition: "ATTACHMENT",
          ContentTransferEncoding: "BASE64",
        })),
      },
    },
    ConfigurationSetName: provider.configuration_set ?? undefined,
    EmailTags: [{ Name: MESSAGE_TAG, Value: mail.id }],
  };
}

/** The error's name alone: its text names the account and the addresses. */
const errorNameOf = (response: Response) =>
  response.headers.get("x-amzn-errortype")?.split(":")[0] ?? "";

function failureOf(response: Response): SendError {
  if (PERMANENT_ERRORS.includes(errorNameOf(response))) {
    return new SendError(SEND_FAILURE.refused, true);
  }
  const isBusy =
    response.status === THROTTLED || response.status >= FIRST_SERVER_ERROR;
  const failure = isBusy ? SEND_FAILURE.busy : SEND_FAILURE.loginRefused;
  return new SendError(failure, false);
}

/** A message whose request may have arrived is not sent as often as one that never left. */
function lossOf(error: unknown, isSending: boolean): SendError {
  const code = error instanceof Error && "code" in error ? error.code : "";
  if (isSending && !NEVER_LEFT.test(String(code))) {
    return new SendError(SEND_FAILURE.unconfirmed, false);
  }
  const isTimeout = error instanceof Error && error.name === "TimeoutError";
  const failure = isTimeout ? SEND_FAILURE.timeout : SEND_FAILURE.unreachable;
  return new SendError(failure, false);
}

export function createSesMailSender({
  provider,
  secretAccessKey,
  timeoutMs,
  fetch,
}: SesSenderSettings): MailSender {
  const { region } = provider;

  async function call(method: "GET" | "POST", path: string, body: string) {
    const url = new URL(path, `https://email.${region}.amazonaws.com`);
    const headers = awsHeadersOf({
      method,
      url,
      body,
      region,
      service: "ses",
      accessKeyId: provider.access_key_id,
      secretAccessKey,
      at: new Date(),
    });
    try {
      const response = await fetch(url, {
        method,
        headers,
        body: body === "" ? undefined : body,
        redirect: "error",
        /** A kept connection that Amazon has closed since would look like a lost answer. */
        keepalive: false,
        signal: AbortSignal.timeout(timeoutMs),
      });
      /** The status alone says whether the message was taken. */
      const answer = await readCapped(response, MAX_ANSWER_BYTES).catch(
        () => null,
      );
      return { response, answer };
    } catch (error) {
      throw lossOf(error, method === "POST");
    }
  }

  return {
    async send(mail) {
      const body = JSON.stringify(requestOf(mail, provider));
      const { response, answer } = await call("POST", SEND_PATH, body);
      if (!response.ok) throw failureOf(response);
      const accepted = answerSchema.safeParse(jsonOf(answer));
      const providerMessageId = accepted.data?.MessageId ?? null;
      return { providerMessageId, refused: [] };
    },
    /** A key that may only send is refused here by name, which still proves the key. */
    async check() {
      const { response } = await call("GET", ACCOUNT_PATH, "");
      if (response.ok || errorNameOf(response) === ACCESS_DENIED) return;
      throw failureOf(response);
    },
  };
}

function jsonOf(bytes: Uint8Array | null): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes ?? undefined));
  } catch {
    return null;
  }
}
