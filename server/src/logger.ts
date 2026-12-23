import pino from "pino";

export const LOG_LEVELS = [
  "trace",
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
  "silent",
] as const;

/** JSON lines on stdout, never a pino `transport`: under Bun it runs in a worker whose module resolution does not survive a bundle. */
export function createLogger(level: (typeof LOG_LEVELS)[number]) {
  return pino({
    level,
    redact: ["*.authorization", "*.apiKey", "*.key", "*.secret", "*.password"],
  });
}

export type Logger = ReturnType<typeof createLogger>;

/** An error's name and code. Its message may quote a prompt or a key, so it is left out. */
export function failureOf(error: unknown) {
  if (!(error instanceof Error)) return { error: "unknown" };
  const code = "code" in error ? String(error.code) : undefined;
  return { error: error.name, code };
}
