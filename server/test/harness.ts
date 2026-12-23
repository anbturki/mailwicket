import { createHash, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { Client } from "pg";
import type { Fetch } from "../src/adapters/ses-mail-sender";
import { startServer } from "../src/composition";
import { loadConfig } from "../src/env";
import { createLogger } from "../src/logger";

const POSTGRES_PORT = process.env.TEST_POSTGRES_PORT ?? "3867";
const INBOX_PORT = process.env.TEST_INBOX_PORT ?? "3869";
const CERTIFICATE = process.env.TEST_CERTIFICATE ?? "";
const SERVER_PORT = 3866;
const PASSWORD = "test-only";
const START_TIMEOUT_MS = 20_000;

export const MAILPIT_SMTP_PORT = Number(process.env.TEST_SMTP_PORT ?? "3868");
export const RUDE_SMTP_PORT = 3865;
export const STARTTLS_PORT = Number(process.env.TEST_STARTTLS_PORT ?? "3863");
export const TLS_PORT = Number(process.env.TEST_TLS_PORT ?? "3864");
const PRIVATE_SMTP_HOSTS = [
  `127.0.0.1:${MAILPIT_SMTP_PORT}`,
  `127.0.0.1:${RUDE_SMTP_PORT}`,
  `localhost:${RUDE_SMTP_PORT}`,
  `localhost:${STARTTLS_PORT}`,
  `127.0.0.1:${STARTTLS_PORT}`,
  `localhost:${TLS_PORT}`,
];
export const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;
export const ADMIN_KEY = createHash("sha256").update("admin").digest("hex");
const ENCRYPTION_KEY = createHash("sha256").update("sealing").digest("hex");

const urlOf = (login: string, database: string) =>
  `postgres://${login}:${PASSWORD}@127.0.0.1:${POSTGRES_PORT}/${database}`;

export async function run(
  url: string,
  text: string,
  values: readonly unknown[] = [],
) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text, [...values])).rows;
  } finally {
    await client.end();
  }
}

/** A database of its own whose login is no superuser. */
export async function createDatabase(name: string) {
  const asOwner = urlOf("postgres", "postgres");
  const url = urlOf(name, name);
  await run(asOwner, `create role ${name} login password '${PASSWORD}'`);
  await run(asOwner, `create database ${name} owner ${name}`);
  return {
    url,
    query: (text: string, values?: readonly unknown[]) =>
      run(url, text, values),
  };
}

const variablesOf = (databaseUrl: string) => ({
  MAIL_DATABASE_URL: databaseUrl,
  MAIL_ADMIN_KEY: ADMIN_KEY,
  MAIL_ENCRYPTION_KEY: ENCRYPTION_KEY,
  MAIL_PORT: String(SERVER_PORT),
  MAIL_PRIVATE_SMTP_HOSTS: PRIVATE_SMTP_HOSTS.join(","),
  MAIL_FIRST_RETRY_MS: "200",
  MAIL_POLL_INTERVAL_MS: "100",
  MAIL_MAX_ATTEMPTS: "3",
});

/** The server as it is shipped, in a process of its own. */
export async function spawnServer(databaseUrl: string) {
  const child = Bun.spawn(["bun", join(import.meta.dir, "../src/main.ts")], {
    stdout: "pipe",
    stderr: "inherit",
    env: {
      PATH: process.env.PATH,
      NODE_EXTRA_CA_CERTS: join(CERTIFICATE, "smtp-cert.pem"),
      ...variablesOf(databaseUrl),
    },
  });
  const log = new Response(child.stdout).text();
  const deadline = Date.now() + START_TIMEOUT_MS;
  const isReady = () =>
    fetch(`${SERVER_URL}/readyz`).then(
      (response) => response.ok,
      () => false,
    );
  while (!(await isReady())) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill();
      throw new Error(`the server did not start\n${await log}`);
    }
    await Bun.sleep(50);
  }
  return {
    /** Asked over HTTP: when bun itself ends the process, `child` does not learn of it. */
    isRunning: () =>
      fetch(`${SERVER_URL}/healthz`).then(
        (response) => response.ok,
        () => false,
      ),
    /** Stops the server as a container stop does, and gives back its log. */
    async stop(): Promise<string> {
      child.kill("SIGTERM");
      await child.exited;
      return log;
    },
    async crash(): Promise<void> {
      child.kill("SIGKILL");
      await child.exited;
    },
  };
}

/** The same server with `amazon` in place of Amazon, and nothing else replaced. */
export async function startWithAmazon(databaseUrl: string, amazon: Fetch) {
  const config = loadConfig(variablesOf(databaseUrl));
  const app = await startServer(config, createLogger("silent"), amazon);
  const server = Bun.serve({ port: SERVER_PORT, fetch: app.handle });
  return async () => {
    await app.close(server.stop(true));
  };
}

interface MailpitMessage {
  readonly From: { readonly Name: string; readonly Address: string };
  readonly To: readonly { readonly Address: string }[];
  readonly Bcc: readonly { readonly Address: string }[];
  readonly Subject: string;
  readonly Text: string;
  readonly HTML: string;
  readonly Attachments: readonly { readonly FileName: string }[];
}

const inbox = async <T>(path: string) =>
  (await (
    await fetch(`http://127.0.0.1:${INBOX_PORT}/api/v1${path}`)
  ).json()) as T;

/** Everything the test mailbox received for an address, headers included. */
export async function receivedBy(address: string) {
  const query = encodeURIComponent(`addressed:"${address}"`);
  const found = await inbox<{ messages: readonly { ID: string }[] }>(
    `/search?query=${query}`,
  );
  return Promise.all(
    found.messages.map(async ({ ID }) => ({
      ...(await inbox<MailpitMessage>(`/message/${ID}`)),
      headers: await inbox<Record<string, readonly string[]>>(
        `/message/${ID}/headers`,
      ),
    })),
  );
}

export const HANG_UP = "hang up";

/** An SMTP server that answers each command as told and remembers every byte it was sent. */
export function startRudeSmtp() {
  const state = {
    replies: {} as Record<string, string>,
    connections: 0,
    heard: "",
  };
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    state.connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.write("220 rude.test\r\n");
    socket.on("data", (data) => {
      state.heard += data;
      for (const line of data.toString().split("\r\n")) {
        const command = line.slice(0, 4).toUpperCase();
        const isCommand = /^(EHLO|STAR|MAIL|RCPT|DATA|QUIT|RSET|\.)$/.test(
          command,
        );
        const reply = state.replies[command] ?? "250 ok";
        if (isCommand && reply === HANG_UP) socket.destroy();
        else if (isCommand && reply !== "") socket.write(`${reply}\r\n`);
      }
    });
  });
  server.listen(RUDE_SMTP_PORT, "127.0.0.1");
  const hangUp = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    state,
    hangUp,
    stop() {
      hangUp();
      server.close();
    },
  };
}

export const REGION = "eu-west-1";
export const TOPIC = `arn:aws:sns:${REGION}:123456789012:mail-events`;
export const CERTIFICATE_URL = `https://sns.${REGION}.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem`;
export const certificate = () =>
  readFileSync(join(CERTIFICATE, "cert.pem"), "utf8");

/** Signs as Amazon SNS documents it, written apart from the server's own code. */
export function signedNotice(changes: Readonly<Record<string, string>>) {
  const fields: Record<string, string> = {
    Type: "Notification",
    MessageId: crypto.randomUUID(),
    TopicArn: TOPIC,
    Message: "",
    Timestamp: new Date().toISOString(),
    ...changes,
  };
  const names =
    fields.Type === "Notification"
      ? ["Message", "MessageId", "Timestamp", "TopicArn", "Type"]
      : [
          "Message",
          "MessageId",
          "SubscribeURL",
          "Timestamp",
          "Token",
          "TopicArn",
          "Type",
        ];
  const text = names.map((name) => `${name}\n${fields[name]}\n`).join("");
  const key = readFileSync(join(CERTIFICATE, "key.pem"), "utf8");
  return {
    ...fields,
    SignatureVersion: "2",
    Signature: sign("sha256", Buffer.from(text), key).toString("base64"),
    SigningCertURL: CERTIFICATE_URL,
  };
}

export async function until<T>(
  read: () => Promise<T | undefined>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("waited too long");
    await Bun.sleep(50);
  }
}
