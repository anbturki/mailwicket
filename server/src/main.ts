import { startServer } from "./composition";
import { loadConfig } from "./env";
import { errorResponse } from "./http/error-response";
import { createLogger, failureOf } from "./logger";

/** Bun answers a body over its own limit without our error body, so ours is a little lower. */
const BODY_LIMIT_MARGIN_BYTES = 1_024;

/** Above the default time a provider check may take; Bun's own 10 seconds would cut it off. */
const IDLE_TIMEOUT_SECONDS = 120;

const config = loadConfig(process.env);
const logger = createLogger(config.LOG_LEVEL);
const app = await startServer(config, logger).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : undefined;
  logger.fatal({ ...failureOf(error), message }, "could not start");
  process.exit(1);
});

const server = Bun.serve({
  port: config.PORT,
  maxRequestBodySize: config.MAX_REQUEST_BYTES + BODY_LIMIT_MARGIN_BYTES,
  idleTimeout: IDLE_TIMEOUT_SECONDS,
  fetch: app.handle,
  error: (error) => errorResponse(logger, error),
});
logger.info({ port: server.port }, "listening");

/** An attempt cut short here is tried again by the next server to start. */
async function shutDown(): Promise<void> {
  const finished = app.close(server.stop());
  await Promise.race([finished, Bun.sleep(config.SHUTDOWN_TIMEOUT_MS)]);
  process.exit(0);
}

process.on("SIGTERM", shutDown);
process.on("SIGINT", shutDown);
