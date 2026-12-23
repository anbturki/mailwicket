import {
  type ClientSettings,
  createSend,
  itemPath,
  type PageQuery,
  type Send,
} from "./http.js";
import type {
  FeedbackInput,
  Message,
  MessageDetail,
  NewSendingKey,
  Page,
  Provider,
  ProviderInput,
  RenderedTemplate,
  SendingKey,
  SendingKeyChange,
  SendingKeyInput,
  Suppression,
  Template,
  TemplateInput,
  TemplateValues,
} from "./types.js";

const ADMIN = "/v1/admin";

const listOf =
  <T>(send: Send, path: string) =>
  (query?: PageQuery) =>
    send<Page<T>>({ path, query: { ...query } });

const deleteOf = (send: Send, path: string) => (item: string) =>
  send<void>({ method: "DELETE", path: itemPath(path, item) });

function providersOf(send: Send) {
  const path = `${ADMIN}/providers`;
  return {
    list: listOf<Provider>(send, path),
    get: (name: string) => send<Provider>({ path: itemPath(path, name) }),
    put: (name: string, body: ProviderInput) =>
      send<Provider>({ method: "PUT", path: itemPath(path, name), body }),
    /** Connects and signs in without sending anything. */
    check: (name: string) =>
      send<void>({ method: "POST", path: `${itemPath(path, name)}/check` }),
    delete: deleteOf(send, path),
  };
}

function keysOf(send: Send) {
  const path = `${ADMIN}/keys`;
  return {
    list: listOf<SendingKey>(send, path),
    get: (id: string) => send<SendingKey>({ path: itemPath(path, id) }),
    create: (body: SendingKeyInput) =>
      send<NewSendingKey>({ method: "POST", path, body }),
    change: (id: string, body: SendingKeyChange) =>
      send<SendingKey>({ method: "PATCH", path: itemPath(path, id), body }),
    /** Ends the key and cancels what it still has in the queue. */
    revoke: (id: string) =>
      send<SendingKey>({ method: "DELETE", path: itemPath(path, id) }),
  };
}

function templatesOf(send: Send) {
  const path = `${ADMIN}/templates`;
  return {
    /** The newest version of each. */
    list: listOf<Template>(send, path),
    get: (name: string, version?: number) =>
      send<Template>({ path: itemPath(path, name), query: { version } }),
    /** Saves a new version, which messages use from now on. */
    put: (name: string, body: TemplateInput) =>
      send<Template>({ method: "PUT", path: itemPath(path, name), body }),
    render: (name: string, values: TemplateValues, version?: number) =>
      send<RenderedTemplate>({
        method: "POST",
        path: `${itemPath(path, name)}/render`,
        body: { values, version },
      }),
    /** Deletes every version. */
    delete: deleteOf(send, path),
  };
}

function messagesOf(send: Send) {
  const path = `${ADMIN}/messages`;
  return {
    list: listOf<Message>(send, path),
    get: (id: string) => send<MessageDetail>({ path: itemPath(path, id) }),
    /** Records what your provider told you about a message. */
    report: (id: string, body: FeedbackInput) =>
      send<MessageDetail>({
        method: "POST",
        path: `${itemPath(path, id)}/events`,
        body,
      }),
  };
}

function suppressionsOf(send: Send) {
  const path = `${ADMIN}/suppressions`;
  return {
    list: listOf<Suppression>(send, path),
    get: (address: string) =>
      send<Suppression>({ path: itemPath(path, address) }),
    add: (address: string) =>
      send<Suppression>({ method: "PUT", path: itemPath(path, address) }),
    /** Refused for a complaint. */
    delete: deleteOf(send, path),
  };
}

/** Set-up calls. `settings.key` is the admin key: keep it on your servers. */
export function createAdminClient(settings: ClientSettings) {
  const send = createSend(settings);
  return {
    providers: providersOf(send),
    keys: keysOf(send),
    templates: templatesOf(send),
    messages: messagesOf(send),
    suppressions: suppressionsOf(send),
  };
}

export type AdminClient = ReturnType<typeof createAdminClient>;
