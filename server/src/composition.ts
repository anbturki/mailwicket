import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createAesGcmSecretBox } from "./adapters/aes-gcm-secret-box";
import {
  createAdminKeyCheck,
  hashOf,
  newSendingKey,
} from "./adapters/api-keys";
import { createDatabase } from "./adapters/postgres-database";
import { createPostgresMailStore } from "./adapters/postgres-mail-store";
import { setUpDatabase } from "./adapters/postgres-setup";
import { createSesMailSender, type Fetch } from "./adapters/ses-mail-sender";
import { endpointOf } from "./adapters/smtp-connection";
import { createSmtpMailSender } from "./adapters/smtp-mail-sender";
import { createSnsFeedbackSource } from "./adapters/sns-feedback-source";
import { createAdmin } from "./application/admin";
import { createFingerprint } from "./application/content";
import { createDelivery, type DeliveryDeps } from "./application/delivery";
import { createFeedbackIntake } from "./application/feedback";
import type { MailSender } from "./application/mail-sender";
import type {
  KeyPaused,
  MailStore,
  StoredProvider,
} from "./application/mail-store";
import { createOutbox } from "./application/outbox";
import {
  createProviderSecrets,
  type ProviderSecrets,
} from "./application/provider-secrets";
import { PROVIDER_KIND } from "./constants";
import type { ServerConfig } from "./env";
import { createCallers } from "./http/callers";
import { createHandler } from "./http/handler";
import { failureOf, type Logger } from "./logger";

const MIGRATIONS = join(import.meta.dir, "../migrations");
const CONNECT_TIMEOUT_MS = 10_000;
const STATEMENT_TIMEOUT_MS = 30_000;
const PURGE_INTERVAL_MS = 3_600_000;
/** An attempt that ran its full time still has this long to record how it ended. */
const HOLD_MARGIN_MS = 60_000;

async function databaseOf(config: ServerConfig, logger: Logger) {
  const caFile = config.DATABASE_CA_FILE;
  return createDatabase({
    url: config.DATABASE_URL,
    poolSize: config.DATABASE_POOL_SIZE,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    statementTimeoutMs: STATEMENT_TIMEOUT_MS,
    ca: caFile === undefined ? null : await readFile(caFile, "utf8"),
    plaintextHosts: config.DATABASE_PLAINTEXT_HOSTS,
    onError: (error) =>
      logger.error(failureOf(error), "idle database connection failed"),
  });
}

function senderFactoryOf(
  config: ServerConfig,
  secrets: ProviderSecrets,
  fetch: Fetch,
) {
  const privateHosts = new Set(config.PRIVATE_SMTP_HOSTS);
  const timeoutMs = config.SEND_TIMEOUT_MS;
  return (provider: StoredProvider): MailSender => {
    const { settings } = provider;
    const secret = secrets.open(provider);
    if (settings.kind === PROVIDER_KIND.ses) {
      return createSesMailSender({
        provider: settings,
        secretAccessKey: secret,
        timeoutMs,
        fetch,
      });
    }
    return createSmtpMailSender({
      provider: settings,
      password: secret,
      privateHosts,
      ehloName: config.EHLO_NAME,
      timeoutMs,
    });
  };
}

const pauseNoteOf =
  (logger: Logger) =>
  ({ keyId, reason }: KeyPaused) =>
    logger.warn({ keyId, reason }, "sending key paused");

function startDelivery({
  config,
  logger,
  ...parts
}: {
  readonly config: ServerConfig;
  readonly logger: Logger;
} & Pick<DeliveryDeps, "store" | "box" | "senderFor">) {
  return createDelivery({
    ...parts,
    settings: {
      parallel: config.PARALLEL_SENDS,
      holdMs: config.SEND_TIMEOUT_MS + HOLD_MARGIN_MS,
      pollMs: config.POLL_INTERVAL_MS,
      maxAttempts: config.MAX_ATTEMPTS,
      firstRetryMs: config.FIRST_RETRY_MS,
    },
    onKeyPaused: pauseNoteOf(logger),
    onAttemptFailed: ({ id, attempts }, { failure, retryInMs }) =>
      logger.warn(
        { messageId: id, attempts, failure, retryInMs },
        "message not sent",
      ),
    onError: (error) => logger.error(failureOf(error), "sending failed"),
  });
}

function startPurge(store: MailStore, retentionDays: number, logger: Logger) {
  const purge = () =>
    store.purge(retentionDays).then(
      (count) => {
        if (count > 0) logger.info({ count }, "old messages deleted");
      },
      (error) => logger.error(failureOf(error), "old messages not deleted"),
    );
  void purge();
  return setInterval(purge, PURGE_INTERVAL_MS);
}

/** Sets the database up, starts sending and answers the handler; the only place adapters are chosen. `fetch` reaches Amazon. */
export async function startServer(
  config: ServerConfig,
  logger: Logger,
  fetch: Fetch = globalThis.fetch,
) {
  const database = await databaseOf(config, logger);
  const { isSuperuser } = await setUpDatabase(database, MIGRATIONS);
  if (isSuperuser) {
    logger.warn("the database login is a superuser: use a role of its own");
  }
  const autoPause = config.AUTO_PAUSE;
  const store = createPostgresMailStore(database, { autoPause });
  const box = createAesGcmSecretBox(config.ENCRYPTION_KEY);
  const secrets = createProviderSecrets(box);
  const senderFor = senderFactoryOf(config, secrets, fetch);
  const newId = () => Bun.randomUUIDv7();
  const delivery = startDelivery({ config, logger, store, box, senderFor });
  const purge = startPurge(store, config.RETENTION_DAYS, logger);
  const privateHosts = new Set(config.PRIVATE_SMTP_HOSTS);

  return {
    handle: createHandler({
      logger,
      store,
      maxRequestBytes: config.MAX_REQUEST_BYTES,
      callers: createCallers({
        store,
        hashOf,
        isAdminKey: createAdminKeyCheck(config.ADMIN_KEY),
      }),
      outbox: createOutbox({
        store,
        box,
        newId,
        fingerprintOf: createFingerprint(config.ENCRYPTION_KEY),
        onAccepted: delivery.wake,
      }),
      admin: createAdmin({
        store,
        secrets,
        senderFor,
        newId,
        newKey: newSendingKey,
        isPrivateHost: (settings) => privateHosts.has(endpointOf(settings)),
      }),
      feedback: createFeedbackIntake({
        store,
        onKeyPaused: pauseNoteOf(logger),
        source: createSnsFeedbackSource(fetch),
      }),
    }),
    /** Finishes the messages being sent, and the requests until `answered`; the rest of the queue waits for the next start. */
    async close(answered: Promise<unknown>): Promise<void> {
      clearInterval(purge);
      await Promise.all([delivery.stop(), answered]);
      await database.close();
    },
  };
}
