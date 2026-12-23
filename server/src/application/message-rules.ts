import { MESSAGE_LIMITS } from "../constants";
import { AppError } from "../errors";
import { isHeaderSafe } from "./addresses";

/** `type/subtype` without parameters (RFC 6838 section 4.2). */
const MEDIA_TYPE =
  /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;
/** Types a mail program reads as more message rather than as a file. */
const STRUCTURED_TYPE = /^(multipart|message)\//i;

export const isFileType = (type: string): boolean =>
  MEDIA_TYPE.test(type) && !STRUCTURED_TYPE.test(type);

export function checkSubject(subject: string): void {
  const isShort = subject.length <= MESSAGE_LIMITS.subjectLength;
  if (isHeaderSafe(subject) && isShort) return;
  throw new AppError("invalid_request", {
    param: "subject",
    detail: `\`subject\` is one line of at most ${MESSAGE_LIMITS.subjectLength} characters.`,
  });
}

export function checkRecipientCount(count: number): void {
  if (count > 0 && count <= MESSAGE_LIMITS.recipients) return;
  throw new AppError("invalid_request", {
    param: "to",
    detail: `A message has 1 to ${MESSAGE_LIMITS.recipients} recipients, \`cc\` and \`bcc\` included.`,
  });
}
