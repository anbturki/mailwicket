import type { NodemailerError } from "nodemailer";
import { type RefusedRecipient, SendError } from "../application/mail-sender";
import { BOUNCE_KIND, type BounceKind, SEND_FAILURE } from "../constants";

/** RFC 4954 section 6: the server wants a login before it takes mail. */
const LOGIN_REQUIRED = 530;
/** RFC 3463 section 3.2: no such mailbox, a mailbox that has moved, and a domain that takes no mail (RFC 7505). */
const NO_SUCH_MAILBOX = /^5\d\d[ -]5\.1\.(1|6|10)\b/;

/** Node's and OpenSSL's names for a certificate or a handshake that is not right. */
const TLS_CODE = /CERT|TLS|SSL/;

const isMailerError = (error: unknown): error is NodemailerError =>
  error instanceof Error && "code" in error;

function bounceKindOf(error: NodemailerError): BounceKind {
  if (error.permanent !== true) return BOUNCE_KIND.soft;
  return NO_SUCH_MAILBOX.test(error.response ?? "")
    ? BOUNCE_KIND.hard
    : BOUNCE_KIND.undetermined;
}

export const refusedOf = (
  errors: readonly NodemailerError[] | undefined,
): readonly RefusedRecipient[] =>
  (errors ?? []).flatMap((error) =>
    error.recipient === undefined
      ? []
      : [{ address: error.recipient, bounceKind: bounceKindOf(error) }],
  );

/** The server's text is never kept: it may repeat the message or the login. */
export function smtpFailureOf(error: unknown): SendError {
  if (error instanceof SendError) return error;
  const transient = (failure: SendError["failure"]) =>
    new SendError(failure, false);
  if (!isMailerError(error)) return transient(SEND_FAILURE.unreachable);
  switch (error.code) {
    case "EAUTH":
    case "ENOAUTH":
      return transient(SEND_FAILURE.loginRefused);
    case "ETLS":
      return transient(SEND_FAILURE.tlsFailed);
    case "ETIMEDOUT":
      return transient(SEND_FAILURE.timeout);
    case "EENVELOPE":
    case "EMESSAGE": {
      const replies = error.rejectedErrors ?? [error];
      if (replies.some((reply) => reply.responseCode === LOGIN_REQUIRED)) {
        return transient(SEND_FAILURE.loginRefused);
      }
      const isUnreadable = replies.some(
        ({ responseCode }) => responseCode === undefined,
      );
      if (isUnreadable) return transient(SEND_FAILURE.unreachable);
      const isFinal = replies.every((reply) => reply.permanent === true);
      if (!isFinal) return transient(SEND_FAILURE.busy);
      const refused = refusedOf(error.rejectedErrors);
      return new SendError(SEND_FAILURE.refused, true, refused);
    }
    default:
      return transient(
        TLS_CODE.test(error.originalCode ?? "")
          ? SEND_FAILURE.tlsFailed
          : SEND_FAILURE.unreachable,
      );
  }
}
