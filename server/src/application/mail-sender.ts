import type { Attachment } from "../../../client/src/types";
import type { BounceKind, SendFailure } from "../constants";
import type { Mailbox } from "./addresses";

/** One message as it is handed to a provider: every address already read, so no provider reads one its own way. */
export interface OutgoingMail {
  /** Our own id, the same on every attempt. */
  readonly id: string;
  readonly from: Mailbox;
  readonly to: readonly Mailbox[];
  readonly cc: readonly Mailbox[];
  readonly bcc: readonly Mailbox[];
  readonly replyTo: Mailbox | null;
  readonly subject: string;
  readonly text: string;
  readonly html: string | null;
  readonly headers: Readonly<Record<string, string>>;
  readonly attachments: readonly Attachment[];
}

/** An address the provider refused while it took the message. */
export interface RefusedRecipient {
  readonly address: string;
  /** `hard` when the provider said there is no such mailbox. */
  readonly bounceKind: BounceKind;
}

export interface SendReceipt {
  readonly providerMessageId: string | null;
  /** Recipients left out although the others were taken. */
  readonly refused: readonly RefusedRecipient[];
}

export interface MailSender {
  /** Resolves once the provider took the message; rejects with `SendError`. */
  send(mail: OutgoingMail): Promise<SendReceipt>;
  /** Connects and signs in, and sends nothing. */
  check(): Promise<void>;
}

/** Why a message was not taken. Never holds the provider's own text, which may repeat the message or a login. */
export class SendError extends Error {
  constructor(
    readonly failure: SendFailure,
    /** Trying again would end the same way. */
    readonly isPermanent: boolean,
    readonly refused: readonly RefusedRecipient[] = [],
  ) {
    super(`not sent: ${failure}`);
    this.name = "SendError";
  }
}
