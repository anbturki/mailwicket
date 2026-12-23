import type { z } from "zod";
import { readCapped } from "../adapters/capped-body";
import { PAGE_LIMIT } from "../constants";
import { AppError } from "../errors";

/** For the whole body: one that trickles in would hold a connection, and a stopping server, for ever. */
const BODY_TIMEOUT_MS = 30_000;
const MAX_CURSOR_LENGTH = 512;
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
  const param = path.length > 0 ? path.join(".") : name;
  if (isUnknownField) {
    throw refuse(param, `\`${param}\` is not a field this server takes.`);
  }
  const where = param === undefined ? "The body" : `\`${param}\``;
  throw refuse(param, `${where} is not valid: ${issue?.message}`);
}

export async function textBody(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  const deadline = AbortSignal.timeout(BODY_TIMEOUT_MS);
  const read = () =>
    readCapped(request, maxBytes, deadline).catch((cause) => {
      throw deadline.aborted ? new AppError("request_timeout") : cause;
    });
  const bytes = declared > maxBytes ? null : await read();
  if (bytes === null) throw new AppError("request_too_large");
  return new TextDecoder().decode(bytes);
}

export async function jsonBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
  maxBytes: number,
): Promise<z.infer<Schema>> {
  const text = await textBody(request, maxBytes);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw refuse(undefined, "The body must be JSON.");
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
