import { domainToASCII } from "node:url";
import { MESSAGE_LIMITS } from "../constants";

export interface Mailbox {
  readonly name: string;
  /** `local@domain`, the domain in lower-case ASCII. */
  readonly address: string;
}

/** RFC 5321 section 4.5.3.1: 64 characters, 255 for the domain, 254 for what fits in a path. */
const MAX_LOCAL_LENGTH = 64;
const MAX_ADDRESS_LENGTH = 254;

/** An unquoted local part (RFC 5322 section 3.2.3, `dot-atom-text`). Quoted ones are refused: programs disagree on how to read them. */
const LOCAL_PART =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^[\d.]+$/;
const NAMED = /^(.*?)\s*<([^<>]*)>$/s;
const QUOTED = /^"([^"\\]*)"$/s;

/** Line breaks, which would start a header of their own, and everything else that is not text (Unicode Cc, line and paragraph separators, lone surrogates). */
const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;
/** Invisible characters that change the order text is read in, so a name could pass for another. */
const REORDERING = /[\u202a-\u202e\u2066-\u2069]/;

export const isHeaderSafe = (text: string): boolean => !UNSAFE.test(text);

export function domainOf(domain: string): string | null {
  const ascii = domainToASCII(domain).toLowerCase();
  const isName = DOMAIN.test(ascii) && !IPV4.test(ascii);
  return isName ? ascii : null;
}

/** The address with its domain in lower-case ASCII; `null` unless it is exactly one plain address. */
export function addressOf(text: string): string | null {
  const at = text.lastIndexOf("@");
  const local = text.slice(0, at);
  if (at < 1 || local.length > MAX_LOCAL_LENGTH || !LOCAL_PART.test(local)) {
    return null;
  }
  const domain = domainOf(text.slice(at + 1));
  if (domain === null) return null;
  const address = `${local}@${domain}`;
  return address.length > MAX_ADDRESS_LENGTH ? null : address;
}

/** `address` or `Name <address>`; `null` for a list, a group or anything else. */
export function mailboxOf(text: string): Mailbox | null {
  if (!isHeaderSafe(text) || REORDERING.test(text)) return null;
  const trimmed = text.trim();
  const named = NAMED.exec(trimmed);
  const [, written = "", inner = trimmed] = named ?? [];
  const name = QUOTED.exec(written)?.[1] ?? written;
  const isPlainName =
    name.length <= MESSAGE_LIMITS.nameLength && !/["\\<>]/.test(name);
  const address = addressOf(inner);
  return address === null || !isPlainName ? null : { name, address };
}

/** The form addresses are compared in. Mail servers may tell `A@x` from `a@x`, but none is known to give them to different people. */
export const comparable = (address: string): string => address.toLowerCase();

/** Whether an address is one of these fields, each `address` or `Name <address>`. */
export const isAmong = (address: string, fields: readonly string[]) =>
  fields.some(
    (field) =>
      comparable(mailboxOf(field)?.address ?? "") === comparable(address),
  );

const EVERY_ADDRESS = "*@";

/** An allowed sender as it is kept: one address, or `*@domain`; `null` for anything else. */
export function senderRuleOf(text: string): string | null {
  const rule = text.trim();
  if (rule.startsWith(EVERY_ADDRESS)) {
    const domain = domainOf(rule.slice(EVERY_ADDRESS.length));
    return domain && `${EVERY_ADDRESS}${domain}`;
  }
  const address = addressOf(rule);
  return address && comparable(address);
}

export function isAllowedSender(
  address: string,
  rules: readonly string[],
): boolean {
  const own = comparable(address);
  const wholeDomain = `${EVERY_ADDRESS}${own.slice(own.lastIndexOf("@") + 1)}`;
  return rules.includes(own) || rules.includes(wholeDomain);
}

/** The order suppressions are written in. */
export function compareAddresses(a: string, b: string): number {
  const [first, second] = [comparable(a), comparable(b)];
  if (first === second) return 0;
  return first < second ? -1 : 1;
}
