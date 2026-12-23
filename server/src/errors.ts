import type { ErrorCode } from "../../client/src/error-codes";

export type { ErrorCode };

interface Refusal {
  readonly status: number;
  readonly detail: string;
}

const REFUSALS: Readonly<Record<ErrorCode, Refusal>> = {
  invalid_request: {
    status: 400,
    detail: "A value in this request is missing or not one it takes.",
  },
  request_too_large: {
    status: 413,
    detail: "This request is larger than the server takes.",
  },
  too_many_requests: {
    status: 429,
    detail: "This key is sending too much at the same moment.",
  },
  request_timeout: {
    status: 408,
    detail: "The body of this request did not arrive in time.",
  },
  invalid_api_key: {
    status: 401,
    detail:
      "This request needs a valid key: send `Authorization: Bearer <key>`.",
  },
  admin_key_required: {
    status: 403,
    detail: "This call needs the admin key.",
  },
  sending_key_required: {
    status: 403,
    detail:
      "The admin key cannot send mail. Create a key at POST /v1/admin/keys.",
  },
  key_paused: {
    status: 403,
    detail: "This key is paused. An admin can let it send again.",
  },
  sender_not_allowed: {
    status: 403,
    detail: "This key may not send from this address.",
  },
  sending_limit_reached: {
    status: 429,
    detail: "This message would pass the key's sending limit.",
  },
  idempotency_key_reused: {
    status: 422,
    detail: "This idempotency key was used with a different message.",
  },
  message_not_found: {
    status: 404,
    detail: "There is no message with this id.",
  },
  message_not_cancelable: {
    status: 409,
    detail: "This message is no longer waiting in the queue.",
  },
  provider_not_found: {
    status: 404,
    detail: "There is no provider with this name.",
  },
  provider_invalid: {
    status: 422,
    detail: "This provider cannot be kept as it is described.",
  },
  provider_check_failed: {
    status: 502,
    detail: "The provider did not accept the connection.",
  },
  key_not_found: { status: 404, detail: "There is no key with this id." },
  template_not_found: {
    status: 404,
    detail: "There is no template with this name and version.",
  },
  template_invalid: {
    status: 422,
    detail: "This template cannot be kept as it is written.",
  },
  template_values_invalid: {
    status: 422,
    detail: "The values do not match the template's variables.",
  },
  suppression_not_found: {
    status: 404,
    detail: "This address is not suppressed.",
  },
  feedback_refused: {
    status: 403,
    detail: "This notification was not accepted.",
  },
  in_use: { status: 409, detail: "A key still uses this provider." },
  not_found: { status: 404, detail: "There is nothing at this path." },
  method_not_allowed: {
    status: 405,
    detail: "This path does not take this method.",
  },
  unavailable: {
    status: 503,
    detail: "The server cannot do this right now. Try again shortly.",
  },
  internal: { status: 500, detail: "Something went wrong on the server." },
};

export interface AppErrorOptions {
  /** Replaces the code's own text; must be fit for the caller to read. */
  readonly detail?: string;
  readonly param?: string;
  readonly retryAfterSeconds?: number;
  /** For the server's log only. */
  readonly cause?: unknown;
  /** Logged with the refusal. Never anything the request said. */
  readonly note?: Readonly<Record<string, string | number | null>>;
}

/** The one error a refusal is thrown as; anything else is answered as `internal`, its message never sent. */
export class AppError extends Error {
  readonly status: number;
  readonly param: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly note: AppErrorOptions["note"];

  constructor(
    readonly code: ErrorCode,
    options: AppErrorOptions = {},
  ) {
    const refusal = REFUSALS[code];
    super(options.detail ?? refusal.detail, { cause: options.cause });
    this.name = "AppError";
    this.status = refusal.status;
    this.param = options.param;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.note = options.note;
  }
}

export function found<T>(value: T | null, code: ErrorCode): T {
  if (value === null) throw new AppError(code);
  return value;
}
