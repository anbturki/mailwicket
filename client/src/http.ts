import type { ErrorCode } from "./error-codes.js";

export interface ClientSettings {
  /** The server's address, such as `http://127.0.0.1:3860`. */
  readonly url: string;
  readonly key: string;
  readonly fetch?: typeof fetch;
}

interface Problem {
  readonly detail?: string;
  readonly code?: ErrorCode;
  readonly param?: string;
}

/** A refusal from the server. */
export class MailError extends Error {
  override readonly name = "MailError";
  readonly code: ErrorCode | "unknown";
  readonly status: number;
  /** The field the refusal is about. */
  readonly param: string | null;
  readonly requestId: string | null;

  constructor(response: Response, problem: Problem | null) {
    const { status, headers } = response;
    super(problem?.detail ?? `The server answered with status ${status}.`);
    this.code = problem?.code ?? "unknown";
    this.status = status;
    this.param = problem?.param ?? null;
    this.requestId = headers.get("x-request-id");
  }
}

export interface Call {
  readonly method?: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number | undefined>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export type Send = <T>(call: Call) => Promise<T>;

export function createSend(settings: ClientSettings): Send {
  const base = settings.url.replace(/\/+$/, "");
  const send = settings.fetch ?? fetch;
  return async <T>({ method = "GET", path, query, headers, body }: Call) => {
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    const response = await send(url, {
      method,
      headers: {
        ...headers,
        authorization: `Bearer ${settings.key}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 204) return undefined as T;
    if (response.ok) return (await response.json()) as T;
    const problem = (await response.json().catch(() => null)) as Problem | null;
    throw new MailError(response, problem);
  };
}

export interface PageQuery {
  readonly limit?: number;
  readonly cursor?: string;
}

export const itemPath = (path: string, item: string) =>
  `${path}/${encodeURIComponent(item)}`;
