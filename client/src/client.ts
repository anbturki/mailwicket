import {
  type ClientSettings,
  createSend,
  itemPath,
  type PageQuery,
} from "./http.js";
import type {
  Message,
  MessageDetail,
  MessageInput,
  Page,
  SendingKey,
} from "./types.js";

export interface SendOptions {
  /** The same key never sends a second message, however often the call is repeated. */
  readonly idempotencyKey?: string;
}

const MESSAGES = "/v1/messages";

/** Sends mail with a sending key. Keep the key on your servers. */
export function createMailClient(settings: ClientSettings) {
  const send = createSend(settings);
  return {
    /** Puts a message in the queue. */
    send(message: MessageInput, { idempotencyKey }: SendOptions = {}) {
      const headers: Record<string, string> = {};
      if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
      return send<Message>({
        method: "POST",
        path: MESSAGES,
        headers,
        body: message,
      });
    },
    /** One of this key's messages, with its events. */
    get: (id: string) => send<MessageDetail>({ path: itemPath(MESSAGES, id) }),
    list: (query?: PageQuery) =>
      send<Page<Message>>({ path: MESSAGES, query: { ...query } }),
    /** Takes back a message that is still queued. */
    cancel: (id: string) =>
      send<Message>({
        method: "POST",
        path: `${itemPath(MESSAGES, id)}/cancel`,
      }),
    /** This key's limit and use. */
    key: () => send<SendingKey>({ path: "/v1/key" }),
  };
}

export type MailClient = ReturnType<typeof createMailClient>;
