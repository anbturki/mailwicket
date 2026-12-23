import type { Page } from "../../../client/src/types";
import { type Admin, shownProvider } from "../application/admin";
import type { FeedbackIntake } from "../application/feedback";
import type { CallerKey, MailStore } from "../application/mail-store";
import type { Accepted, Outbox } from "../application/outbox";
import { FEEDBACK_PATH, TEMPLATE_LIMITS } from "../constants";
import { AppError, found } from "../errors";
import {
  keyChangeSchema,
  keyInputSchema,
  providerInputSchema,
  renderInputSchema,
  templateInputSchema,
} from "./admin-model";
import { createBytesInProgress } from "./bytes-in-progress";
import type { Callers } from "./callers";
import { feedbackInputSchema, messageInputSchema } from "./message-model";
import {
  cursorOf,
  idempotencyKeyOf,
  jsonBody,
  pageOf,
  parsed,
  textBody,
} from "./request-reader";
import { idSchema, nameSchema } from "./shared-model";

const MAX_ADMIN_BODY_BYTES = 262_144;
/** JSON may write a character as six. */
const MAX_TEMPLATE_BODY_BYTES = 6 * TEMPLATE_LIMITS.bytes;
/** An SNS message is at most 256 KB (docs.aws.amazon.com/sns/latest/dg/sns-message-attributes.html), JSON inside JSON here. */
const MAX_FEEDBACK_BODY_BYTES = 512 * 1_024;
/** How many messages of the largest size one key may send at the same moment; of small ones, thousands. */
const LARGEST_AT_ONCE_PER_KEY = 4;
const CREATED = 201;
const ACCEPTED = 202;
const NO_CONTENT = 204;
const REPLAYED = "idempotent-replayed";

export interface RouteRequest {
  readonly request: Request;
  readonly query: URLSearchParams;
  /** The path's one variable part, decoded, or empty. */
  readonly item: string;
}

type Answer = (call: RouteRequest) => Promise<Response>;
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface Route {
  readonly path: RegExp;
  readonly methods: Partial<Record<Method, Answer>>;
}

export interface RoutesDeps {
  readonly callers: Callers;
  readonly outbox: Outbox;
  readonly admin: Admin;
  readonly feedback: FeedbackIntake;
  readonly store: MailStore;
  readonly maxRequestBytes: number;
}

const noContent = () => new Response(null, { status: NO_CONTENT });

const pageResponse = <T>({ data, next_cursor }: Page<T>) =>
  Response.json({ data, next_cursor: next_cursor && cursorOf(next_cursor) });

const isId = (text: string) => idSchema.safeParse(text).success;
const isText = (text: string) => /^[\x21-\x7e]+$/.test(text);
const idOf = (item: string) => parsed(idSchema, item, "id");
const nameOf = (item: string) => parsed(nameSchema, item, "name");

function versionOf(query: URLSearchParams): number | null {
  const text = query.get("version");
  if (text === null) return null;
  return parsed(
    renderInputSchema.shape.version.unwrap(),
    Number(text),
    "version",
  );
}

/** A body that does not say how long it is counts as the longest. */
const bytesOf = ({ headers }: Request, longest: number) =>
  Number(headers.get("content-length") ?? longest);

function createSend({ outbox, maxRequestBytes }: RoutesDeps) {
  const hold = createBytesInProgress(LARGEST_AT_ONCE_PER_KEY * maxRequestBytes);
  return async ({ request }: RouteRequest, key: CallerKey) => {
    const idempotencyKey = idempotencyKeyOf(request);
    const memory = hold(key.id);
    memory.add(bytesOf(request, maxRequestBytes));
    try {
      const body = await jsonBody(request, messageInputSchema, maxRequestBytes);
      const message = await outbox.prepare(key, body, idempotencyKey);
      /** A short request can name a template that makes a long message. */
      if (body.template !== undefined) memory.add(message.sealedContent.length);
      const accepted = await outbox.accept(message);
      return acceptedResponse(accepted);
    } finally {
      memory.release();
    }
  };
}

const acceptedResponse = ({ message, isReplay }: Accepted) =>
  Response.json(message, {
    status: ACCEPTED,
    headers: isReplay ? { [REPLAYED]: "true" } : undefined,
  });

function senderRoutes(deps: RoutesDeps): readonly Route[] {
  const { callers, store } = deps;

  const withKey =
    (answer: (call: RouteRequest, key: CallerKey) => Promise<Response>) =>
    async (call: RouteRequest) =>
      answer(call, await callers.key(call.request));

  return [
    {
      path: /^\/v1\/messages$/,
      methods: {
        POST: withKey(createSend(deps)),
        GET: withKey(async ({ query }, key) =>
          pageResponse(await store.messages(pageOf(query, isId), key.id)),
        ),
      },
    },
    {
      path: /^\/v1\/messages\/([^/]+)$/,
      methods: {
        GET: withKey(async ({ item }, key) => {
          const message = await store.message(idOf(item), key.id);
          return Response.json(found(message, "message_not_found"));
        }),
      },
    },
    {
      path: /^\/v1\/messages\/([^/]+)\/cancel$/,
      methods: {
        POST: withKey(async ({ item }, key) => {
          const outcome = await store.cancel(idOf(item), key.id);
          if (outcome === "missing") throw new AppError("message_not_found");
          if (outcome === "too_late") {
            throw new AppError("message_not_cancelable");
          }
          return Response.json(outcome);
        }),
      },
    },
    {
      path: /^\/v1\/key$/,
      methods: {
        GET: withKey(async (_call, key) =>
          Response.json(found(await store.key(key.id), "key_not_found")),
        ),
      },
    },
  ];
}

/** Open to anyone: what arrives is believed only for its signature. */
function feedbackRoutes({ feedback }: RoutesDeps): readonly Route[] {
  return [
    {
      path: new RegExp(`^${FEEDBACK_PATH}/([^/]+)$`),
      methods: {
        POST: async ({ request, item }) => {
          const body = await textBody(request, MAX_FEEDBACK_BODY_BYTES);
          if (!nameSchema.safeParse(item).success) {
            throw new AppError("feedback_refused");
          }
          await feedback.receive(item, body);
          return noContent();
        },
      },
    },
  ];
}

function providerRoutes({ admin, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/providers$/,
      methods: {
        GET: async ({ query }) => {
          const page = await store.providers(pageOf(query, isText));
          return pageResponse({ ...page, data: page.data.map(shownProvider) });
        },
      },
    },
    {
      path: /^\/v1\/admin\/providers\/([^/]+)$/,
      methods: {
        GET: async ({ item }) => {
          const provider = await store.provider(nameOf(item));
          return Response.json(
            shownProvider(found(provider, "provider_not_found")),
          );
        },
        PUT: async ({ request, item }) => {
          const name = nameOf(item);
          const body = await jsonBody(
            request,
            providerInputSchema,
            MAX_ADMIN_BODY_BYTES,
          );
          return Response.json(await admin.saveProvider(name, body));
        },
        DELETE: async ({ item }) => {
          await admin.deleteProvider(nameOf(item));
          return noContent();
        },
      },
    },
    {
      path: /^\/v1\/admin\/providers\/([^/]+)\/check$/,
      methods: {
        POST: async ({ item }) => {
          await admin.checkProvider(nameOf(item));
          return noContent();
        },
      },
    },
  ];
}

function keyRoutes({ admin, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/keys$/,
      methods: {
        GET: async ({ query }) =>
          pageResponse(await store.keys(pageOf(query, isId))),
        POST: async ({ request }) => {
          const body = await jsonBody(
            request,
            keyInputSchema,
            MAX_ADMIN_BODY_BYTES,
          );
          return Response.json(await admin.createKey(body), {
            status: CREATED,
          });
        },
      },
    },
    {
      path: /^\/v1\/admin\/keys\/([^/]+)$/,
      methods: {
        GET: async ({ item }) =>
          Response.json(found(await store.key(idOf(item)), "key_not_found")),
        PATCH: async ({ request, item }) => {
          const id = idOf(item);
          const body = await jsonBody(
            request,
            keyChangeSchema,
            MAX_ADMIN_BODY_BYTES,
          );
          return Response.json(await admin.changeKey(id, body));
        },
        DELETE: async ({ item }) => {
          const key = await store.revokeKey(idOf(item));
          return Response.json(found(key, "key_not_found"));
        },
      },
    },
  ];
}

function templateRoutes({ admin, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/templates$/,
      methods: {
        GET: async ({ query }) =>
          pageResponse(await store.templates(pageOf(query, isText))),
      },
    },
    {
      path: /^\/v1\/admin\/templates\/([^/]+)$/,
      methods: {
        GET: async ({ item, query }) => {
          const name = nameOf(item);
          const template = await store.template(name, versionOf(query));
          return Response.json(found(template, "template_not_found"));
        },
        PUT: async ({ request, item }) => {
          const name = nameOf(item);
          const body = await jsonBody(
            request,
            templateInputSchema,
            MAX_TEMPLATE_BODY_BYTES,
          );
          return Response.json(await admin.saveTemplate(name, body));
        },
        DELETE: async ({ item }) => {
          await admin.deleteTemplate(nameOf(item));
          return noContent();
        },
      },
    },
    {
      path: /^\/v1\/admin\/templates\/([^/]+)\/render$/,
      methods: {
        POST: async ({ request, item }) => {
          const name = nameOf(item);
          const { version, values } = await jsonBody(
            request,
            renderInputSchema,
            MAX_TEMPLATE_BODY_BYTES,
          );
          return Response.json(
            await admin.renderTemplate(name, version ?? null, values),
          );
        },
      },
    },
  ];
}

function messageRoutes({ feedback, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/messages$/,
      methods: {
        GET: async ({ query }) =>
          pageResponse(await store.messages(pageOf(query, isId), null)),
      },
    },
    {
      path: /^\/v1\/admin\/messages\/([^/]+)$/,
      methods: {
        GET: async ({ item }) => {
          const message = await store.message(idOf(item), null);
          return Response.json(found(message, "message_not_found"));
        },
      },
    },
    {
      path: /^\/v1\/admin\/messages\/([^/]+)\/events$/,
      methods: {
        POST: async ({ request, item }) => {
          const id = idOf(item);
          const body = await jsonBody(
            request,
            feedbackInputSchema,
            MAX_ADMIN_BODY_BYTES,
          );
          return Response.json(await feedback.report(id, body));
        },
      },
    },
  ];
}

function suppressionRoutes({ admin, store }: RoutesDeps): readonly Route[] {
  return [
    {
      path: /^\/v1\/admin\/suppressions$/,
      methods: {
        GET: async ({ query }) =>
          pageResponse(await store.suppressions(pageOf(query, isText))),
      },
    },
    {
      path: /^\/v1\/admin\/suppressions\/([^/]+)$/,
      methods: {
        GET: async ({ item }) => Response.json(await admin.suppression(item)),
        PUT: async ({ item }) =>
          Response.json(await admin.addSuppression(item)),
        DELETE: async ({ item }) => {
          await admin.removeSuppression(item);
          return noContent();
        },
      },
    },
  ];
}

/** Every one of these routes, whichever it is, asks for the admin key first. */
function guarded(routes: readonly Route[], callers: Callers): readonly Route[] {
  const behind =
    (answer: Answer): Answer =>
    async (call) => {
      await callers.admin(call.request);
      return answer(call);
    };
  return routes.map(({ path, methods }) => ({
    path,
    methods: Object.fromEntries(
      Object.entries(methods).map(([name, answer]) => [name, behind(answer)]),
    ),
  }));
}

export function createRoutes(deps: RoutesDeps): readonly Route[] {
  const adminRoutes = [
    providerRoutes,
    keyRoutes,
    templateRoutes,
    messageRoutes,
    suppressionRoutes,
  ].flatMap((routesOf) => routesOf(deps));
  return [
    ...senderRoutes(deps),
    ...feedbackRoutes(deps),
    ...guarded(adminRoutes, deps.callers),
  ];
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new AppError("not_found");
  }
}

export function findRoute(
  routes: readonly Route[],
  method: string,
  path: string,
): { readonly answer: Answer; readonly item: string } {
  for (const route of routes) {
    const match = route.path.exec(path);
    if (match === null) continue;
    const answer = Object.entries(route.methods).find(
      ([name]) => name === method,
    )?.[1];
    if (answer === undefined) throw new AppError("method_not_allowed");
    return { answer, item: decoded(match[1] ?? "") };
  }
  throw new AppError("not_found");
}
