import type { z } from "zod";
import { readCapped } from "../adapters/capped-body";
import { PAGE_LIMIT } from "../constants";
import { AppError } from "../errors";
import { failureOf } from "../logger";

/** For the whole body: one that trickles in would hold a connection, and a stopping server, for ever. */
const BODY_TIMEOUT_MS = 30_000;
/** Far more than any call needs. Parsing and checking millions of tiny ones costs a hundred times the memory of the body. */
const MAX_JSON_PARTS = 10_000;
const MAX_CURSOR_LENGTH = 512;
/** A field name comes from the request, and may be most of it. */
const MAX_SHOWN_NAME_LENGTH = 100;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

const refuse = (param: string | undefined, detail: string) =>
  new AppError("invalid_request", { param, detail });

/** The first problem, by the field it is in. Never the value: it may be part of a message. */
export function parsed<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  name?: string,
): z.infer<Schema> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  const isUnknownField = issue?.code === "unrecognized_keys";
  const field = isUnknownField ? issue.keys[0] : undefined;
  const path = [...(issue?.path ?? []), field].filter(
    (part) => part !== undefined,
  );
  const param =
    path.length > 0 ? path.join(".").slice(0, MAX_SHOWN_NAME_LENGTH) : name;
  if (isUnknownField) {
    throw refuse(param, `\`${param}\` is not a field this server takes.`);
  }
  const where = param === undefined ? "The body" : `\`${param}\``;
  throw refuse(param, `${where} is not valid: ${issue?.message}`);
}

async function bytesOf(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  const deadline = AbortSignal.timeout(BODY_TIMEOUT_MS);
  const read = () =>
    readCapped(request, maxBytes, deadline).catch((cause) => {
      throw deadline.aborted ? new AppError("request_timeout") : cause;
    });
  const bytes = declared > maxBytes ? null : await read();
  if (bytes === null) throw new AppError("request_too_large");
  return bytes;
}

export const textBody = async (request: Request, maxBytes: number) =>
  new TextDecoder().decode(await bytesOf(request, maxBytes));

const [QUOTE, BACKSLASH, ...PART_STARTS] = Buffer.from('"\\,[{');

/** Whether the JSON holds more members, items and brackets than allowed, read without building any of it. */
function hasTooManyParts(json: Uint8Array): boolean {
  let parts = 0;
  let isInString = false;
  for (let index = 0; index < json.length; index += 1) {
    const byte = json[index];
    if (byte === QUOTE) isInString = !isInString;
    else if (isInString && byte === BACKSLASH) index += 1;
    else if (!isInString && PART_STARTS.includes(byte ?? 0)) parts += 1;
    if (parts > MAX_JSON_PARTS) return true;
  }
  return false;
}

export async function jsonBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
  maxBytes: number,
): Promise<z.infer<Schema>> {
  const bytes = await bytesOf(request, maxBytes);
  if (hasTooManyParts(bytes)) {
    throw refuse(undefined, `The body has over ${MAX_JSON_PARTS} parts.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new AppError("invalid_request", {
      detail: "The body must be JSON.",
      note: {
        error: failureOf(error).error,
        receivedBytes: bytes.byteLength,
        declaredBytes: request.headers.get("content-length"),
      },
    });
  }
  return parsed(schema, value);
}

export function idempotencyKeyOf(request: Request): string | null {
  const key = request.headers.get("idempotency-key");
  if (key === null || IDEMPOTENCY_KEY.test(key)) return key;
  throw refuse(
    "Idempotency-Key",
    "`Idempotency-Key` is 1 to 255 visible ASCII characters.",
  );
}

/** `after` is what the last page ended with; `isPosition` says whether this list could have given it. */
export function pageOf(
  query: URLSearchParams,
  isPosition: (after: string) => boolean,
) {
  const limit = Number(query.get("limit") ?? PAGE_LIMIT.default);
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_LIMIT.maximum) {
    throw refuse("limit", `\`limit\` is 1 to ${PAGE_LIMIT.maximum}.`);
  }
  const cursor = query.get("cursor");
  if (cursor === null) return { limit, after: null };
  const after = Buffer.from(cursor, "base64url").toString("utf8");
  if (cursor.length > MAX_CURSOR_LENGTH || !isPosition(after)) {
    throw refuse("cursor", "`cursor` is not one this server gave.");
  }
  return { limit, after };
}

export const cursorOf = (last: string): string =>
  Buffer.from(last).toString("base64url");
