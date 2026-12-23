import { z } from "zod";
import { LOG_LEVELS } from "./logger";
import { ENV_PREFIX } from "./product";

const ADMIN_KEY_MIN_LENGTH = 32;
const DEFAULT_PORT = 3860;
const MEBIBYTE = 1_048_576;

const listOf = (text: string): readonly string[] =>
  text
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item !== "");

const list = z.string().default("").transform(listOf);

const hostsWithPort = list.refine(
  (items) =>
    items.every((item) => /^([a-z0-9._-]+|\[[0-9a-f:]+\]):\d{1,5}$/.test(item)),
  "list hosts with their port, such as mailpit:1025",
);

function whole(fallback: number, minimum: number, maximum: number) {
  return z.coerce.number().int().min(minimum).max(maximum).default(fallback);
}

const schema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "a postgres:// URL"),
  DATABASE_CA_FILE: z.string().optional(),
  DATABASE_PLAINTEXT_HOSTS: list,
  DATABASE_POOL_SIZE: whole(10, 2, 200),
  ADMIN_KEY: z
    .string()
    .min(ADMIN_KEY_MIN_LENGTH)
    .regex(/^[\x21-\x7e]+$/, "visible ASCII characters only"),
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "64 hexadecimal digits")
    .transform((text) => Buffer.from(text, "hex")),
  PORT: whole(DEFAULT_PORT, 1, 65_535),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
  PRIVATE_SMTP_HOSTS: hostsWithPort,
  EHLO_NAME: z
    .string()
    .regex(/^[A-Za-z0-9.[\]:-]{1,253}$/, "a host name")
    .default("[127.0.0.1]"),
  MAX_REQUEST_BYTES: whole(10 * MEBIBYTE, 65_536, 50 * MEBIBYTE),
  PARALLEL_SENDS: whole(10, 2, 100),
  SEND_TIMEOUT_MS: whole(60_000, 1_000, 600_000),
  MAX_ATTEMPTS: whole(10, 1, 50),
  FIRST_RETRY_MS: whole(30_000, 100, 3_600_000),
  POLL_INTERVAL_MS: whole(1_000, 100, 60_000),
  RETENTION_DAYS: whole(30, 7, 3_650),
  AUTO_PAUSE: z
    .enum(["true", "false"])
    .default("true")
    .transform((text) => text === "true"),
  SHUTDOWN_TIMEOUT_MS: whole(65_000, 0, 660_000),
});

type Variables = Readonly<Record<string, string | undefined>>;

/** The server's variables without their prefix; an empty one counts as not set, as compose files write them. */
function ownVariables(source: Variables): Variables {
  const own: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (name.startsWith(ENV_PREFIX) && value) {
      own[name.slice(ENV_PREFIX.length)] = value;
    }
  }
  return own;
}

/** Refuses to start on a bad value, naming the variable and never its value. */
export function loadConfig(source: Variables) {
  const result = schema.safeParse(ownVariables(source));
  if (result.success) return result.data;
  const problems = result.error.issues.map(
    ({ path, message }) => `${ENV_PREFIX}${path.join(".")}: ${message}`,
  );
  throw new Error(`invalid configuration\n${problems.join("\n")}`);
}

export type ServerConfig = ReturnType<typeof loadConfig>;
