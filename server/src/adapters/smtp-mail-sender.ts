import { isIP, type Socket } from "node:net";
import {
  createTransport,
  type SMTPSentMessageInfo,
  type SMTPTransportOptions,
  type Transporter,
} from "nodemailer";
import {
  type MailSender,
  type OutgoingMail,
  SendError,
} from "../application/mail-sender";
import type { SmtpSettings } from "../application/mail-store";
import { SEND_FAILURE, type SendFailure, SMTP_SECURITY } from "../constants";
import { openSmtpSocket } from "./smtp-connection";
import { refusedOf, smtpFailureOf } from "./smtp-failures";

export interface SmtpSenderSettings {
  readonly provider: SmtpSettings;
  readonly password: string;
  /** `host:port` of the servers that may be private or plain. */
  readonly privateHosts: ReadonlySet<string>;
  /** Sent in EHLO; the machine's own name would tell the provider about your network. */
  readonly ehloName: string;
  readonly timeoutMs: number;
}

/** Once the whole message is with the server, these say nothing about whether it was taken. */
const UNANSWERED: readonly SendFailure[] = [
  SEND_FAILURE.timeout,
  SEND_FAILURE.unreachable,
  SEND_FAILURE.tlsFailed,
];

type Exchange<T> = (
  transport: Transporter<SMTPSentMessageInfo, SMTPTransportOptions>,
) => Promise<T>;

const addressesOf = (mail: OutgoingMail) =>
  [mail.to, mail.cc, mail.bcc].flat().map(({ address }) => address);

function messageOf(mail: OutgoingMail) {
  const domain = mail.from.address.slice(mail.from.address.lastIndexOf("@"));
  return {
    envelope: { from: mail.from.address, to: addressesOf(mail) },
    messageId: `<${mail.id}${domain}>`,
    from: mail.from,
    to: [...mail.to],
    cc: [...mail.cc],
    replyTo: mail.replyTo ?? undefined,
    subject: mail.subject,
    text: mail.text,
    html: mail.html ?? undefined,
    headers: { ...mail.headers },
    attachments: mail.attachments.map((file) => ({
      filename: file.filename,
      contentType: file.content_type,
      contentDisposition: "attachment" as const,
      content: Buffer.from(file.content, "base64"),
    })),
  };
}

/** nodemailer notes how long a message was once all of it is written, which begins only after the server answered DATA. */
const noteEnd = (onEnd: () => void) => ({
  info(entry: unknown) {
    const isWritten =
      typeof entry === "object" && entry !== null && "outByteCount" in entry;
    if (isWritten) onEnd();
  },
});

/** Runs a send, and tells one that lost only the server's answer from one that never handed the message over. */
async function confirmed<T>(send: (onEnd: () => void) => Promise<T>) {
  let isHandedOver = false;
  try {
    return await send(() => {
      isHandedOver = true;
    });
  } catch (error) {
    const isUnanswered =
      error instanceof SendError && UNANSWERED.includes(error.failure);
    if (!isHandedOver || !isUnanswered) throw error;
    throw new SendError(SEND_FAILURE.unconfirmed, false);
  }
}

function expiryOf(deadline: AbortSignal): Promise<never> {
  const { promise, reject } = Promise.withResolvers<never>();
  deadline.addEventListener("abort", () =>
    reject(new SendError(SEND_FAILURE.timeout, false)),
  );
  return promise;
}

function optionsOf(
  { provider, password, ehloName, timeoutMs }: SmtpSenderSettings,
  connection: Socket,
  onEnd: () => void,
): SMTPTransportOptions {
  const { host, port, security, username } = provider;
  return {
    logger: noteEnd(onEnd),
    host,
    port,
    connection,
    name: ehloName,
    secure: security === SMTP_SECURITY.tls,
    requireTLS: security === SMTP_SECURITY.starttls,
    ignoreTLS: security === SMTP_SECURITY.none,
    tls: { servername: isIP(host) === 0 ? host : undefined },
    auth: username === null ? undefined : { user: username, pass: password },
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/** Any SMTP server (RFC 5321), a new connection for each message. */
export function createSmtpMailSender(settings: SmtpSenderSettings): MailSender {
  const { provider, privateHosts, timeoutMs } = settings;

  async function onSocket<T>(
    run: Exchange<T>,
    onEnd: () => void,
    deadline: AbortSignal,
  ) {
    const socket = await openSmtpSocket(provider, privateHosts, deadline);
    /** Ends an exchange that takes too long, whatever the server is doing. */
    const cutOff = () => socket.destroy();
    deadline.addEventListener("abort", cutOff);
    try {
      return await run(createTransport(optionsOf(settings, socket, onEnd)));
    } finally {
      deadline.removeEventListener("abort", cutOff);
      socket.destroy();
    }
  }

  async function exchange<T>(run: Exchange<T>, onEnd = () => {}): Promise<T> {
    const deadline = AbortSignal.timeout(timeoutMs);
    try {
      return await Promise.race([
        onSocket(run, onEnd, deadline),
        expiryOf(deadline),
      ]);
    } catch (error) {
      throw smtpFailureOf(error);
    }
  }

  return {
    send: (mail) =>
      confirmed((onEnd) =>
        exchange(async (transport) => {
          const sent = await transport.sendMail(messageOf(mail));
          return {
            providerMessageId: sent.messageId,
            refused: refusedOf(sent.rejectedErrors),
          };
        }, onEnd),
      ),
    check: () =>
      exchange(async (transport) => {
        await transport.verify();
      }),
  };
}
