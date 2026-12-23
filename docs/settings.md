# Settings

The server reads environment variables when it starts. It refuses to start on a bad one and names it.

## Required

| Variable | What it is |
|---|---|
| `MAIL_DATABASE_URL` | `postgres://user:password@host:port/database` |
| `MAIL_ADMIN_KEY` | The admin key, at least 32 characters. Make one with `openssl rand -hex 32`. |
| `MAIL_ENCRYPTION_KEY` | 64 hexadecimal digits that encrypt provider passwords and waiting messages. Make them with `openssl rand -hex 32`. If you change it, enter every provider's password again; messages still waiting fail. |

## Database

Postgres 14 or later. Give the server a login of its own that may create a schema in its database:

```sql
create role mail login password '...';
create database mail owner mail;
```

It keeps everything in the schema `mail`, and makes and updates its tables when it starts. It will not start if another login can add to that schema.

| Variable | Default | What it is |
|---|---|---|
| `MAIL_DATABASE_CA_FILE` | the system's | The certificate authority the database is checked against |
| `MAIL_DATABASE_PLAINTEXT_HOSTS` | none | Database hosts reached without TLS, for a private network only. The server's own machine never needs TLS. |
| `MAIL_DATABASE_POOL_SIZE` | `10` | Connections at most |

`sslmode` in the URL is not read: the connection is always encrypted and checked, except to the hosts above.

## Sending

| Variable | Default | What it is |
|---|---|---|
| `MAIL_PRIVATE_SMTP_HOSTS` | none | SMTP servers that may have a private address or no TLS, each with its port: `mailpit:1025,10.0.0.5:587`. All others must be on the public internet. |
| `MAIL_EHLO_NAME` | `[127.0.0.1]` | The name the server gives itself to SMTP servers |
| `MAIL_PARALLEL_SENDS` | `10` | Messages sent at the same time, by each server. Keys take turns, and one provider gets at most half, so one that hangs leaves room for the others. Two that hang can hold up the rest until they time out. |
| `MAIL_SEND_TIMEOUT_MS` | `60000` | The longest one attempt may take |
| `MAIL_MAX_ATTEMPTS` | `10` | Attempts before a message fails |
| `MAIL_FIRST_RETRY_MS` | `30000` | The wait after the first failure. It doubles each time, up to an hour, and is shortened at random by up to half. |
| `MAIL_POLL_INTERVAL_MS` | `1000` | How often the queue is read when nothing new came in |
| `MAIL_AUTO_PAUSE` | `true` | Pause a key when, over 24 hours, at least 10 recipients and 10% bounced hard, or at least 3 and 0.5% complained |

## Server

| Variable | Default | What it is |
|---|---|---|
| `MAIL_PORT` | `3860` | The port it listens on |
| `MAIL_LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error`, `fatal` or `silent` |
| `MAIL_MAX_REQUEST_BYTES` | `10485760` | The largest message, attachments included |
| `MAIL_RETENTION_DAYS` | `30` | Finished messages are deleted after this many days, at least 7, and their idempotency keys with them. A bounce reported later than that is not recorded. |
| `MAIL_SHUTDOWN_TIMEOUT_MS` | `65000` | How long a stop waits for messages being sent. Give your container at least as long, or a message cut off at the end may be sent twice. |

The log is JSON on standard output. It holds no addresses, message text or keys.

`GET /healthz` answers while the server runs, and `GET /readyz` while it reaches its database.
