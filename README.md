# mailwicket

mailwicket is an email service you run in front of your own provider: any SMTP server, or Amazon SES. Your apps call one endpoint with keys you make. It queues each message in your own Postgres, tries again when the provider is busy, and stops mailing addresses that bounced or complained.

Part of Duraton, a family of open source backend modules. It works on its own.

**Status: alpha.** Anything may change between versions.

The project is provided as is. There is no promised support, response time or roadmap.

## What you get

- One HTTP call to send, with a [TypeScript client](client/README.md). The message is safe in Postgres before the call is answered.
- Idempotency keys: ask twice with the same key and the message is queued once.
- Sending keys that name the addresses they may send from and how many recipients they may mail per hour or day.
- A key is paused by itself when too much of its mail bounces or is marked as spam.
- Templates with versions and typed variables. Values are escaped in HTML, and a value cannot be placed where it would act as code.
- What became of each message: delivered, delayed, bounced or complained. Amazon SES reports it here, and its notifications are believed only with a valid signature.
- A suppression list: an address that bounced hard or complained is not mailed again, unless an admin takes it off.
- Provider passwords are encrypted in the database and never shown. Message bodies are encrypted while they wait and deleted once sent.

## Quickstart

You need Docker, and `curl` to make the calls. No real mail is sent: a test mailbox takes it.

1. Get the code, make the local secrets, and start Postgres, the server and the mailbox.

   ```sh
   git clone https://github.com/anbturki/mailwicket.git && cd mailwicket
   docker run --rm postgres:18-alpine sh -c 'for name in POSTGRES_PASSWORD MAIL_DB_PASSWORD MAIL_ADMIN_KEY MAIL_ENCRYPTION_KEY; do echo "$name=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d " \n")"; done' > .env
   docker compose up -d --build --wait
   ```

2. Add the mailbox as a provider, and make a key that may send as `@shop.test`, to at most 100 recipients a day.

   ```sh
   . ./.env
   admin() { curl -s "http://127.0.0.1:3860/v1/admin/$2" -X "$1" -H "authorization: Bearer $MAIL_ADMIN_KEY" -H 'content-type: application/json' ${3:+-d "$3"}; echo; }

   admin PUT providers/mailbox '{"kind":"smtp","host":"mailpit","port":1025,"security":"none"}'
   MAIL_KEY=$(admin POST keys '{"name":"my app","provider":"mailbox","allowed_senders":["*@shop.test"],"limit":{"recipients":100,"per":"day"}}' | sed 's/.*"key":"\([^"]*\)".*/\1/')
   ```

3. Send a message. Run it twice: the idempotency key makes it one message.

   ```sh
   curl -s http://127.0.0.1:3860/v1/messages \
     -H "authorization: Bearer $MAIL_KEY" \
     -H 'content-type: application/json' \
     -H 'idempotency-key: order-1001' \
     -d '{"from":"Shop <orders@shop.test>","to":"ana@example.test","subject":"Your order","text":"It is on its way."}'
   ```

4. Read it at <http://127.0.0.1:3862>, and see what happened to it.

   ```sh
   curl -s http://127.0.0.1:3860/v1/messages -H "authorization: Bearer $MAIL_KEY"
   ```

`docker compose down --volumes` removes everything the quickstart made.

## Send real mail

The server is the image `ghcr.io/anbturki/mailwicket:next`, for amd64 and arm64. [Settings](docs/settings.md) lists its variables and the database it needs.

Set up your domain with your provider first (SPF, DKIM and DMARC records). mailwicket does not check them.

**Any SMTP server.** Use `starttls`, usually on port 587, or `tls`, usually on port 465. The connection must be encrypted and the certificate valid.

```sh
admin PUT providers/main '{"kind":"smtp","host":"smtp.example.com","port":587,"security":"starttls","username":"<user>","password":"<password>"}'
admin POST providers/main/check
```

`check` signs in and sends nothing. SMTP has no way to report bounces later. Tell mailwicket about them with [`POST /v1/admin/messages/<id>/events`](docs/http-api.md#report-what-happened).

**Amazon SES**, with an access key that may call `ses:SendEmail`:

```sh
admin PUT providers/ses '{"kind":"ses","region":"eu-west-1","access_key_id":"<id>","secret_access_key":"<secret>","configuration_set":"<name>","topic_arn":"<arn>"}'
```

To get deliveries, bounces and complaints:

1. Make a standard SNS topic in the same region, and set its `SignatureVersion` to `2`.
2. In your SES configuration set, publish the events Send, Delivery, Delivery delay, Bounce, Complaint and Reject to that topic.
3. Subscribe `https://<your address>/v1/feedback/ses/ses` to the topic over HTTPS. The last part is the provider's name. Leave raw message delivery off. mailwicket confirms the subscription itself.

**From an app:**

```ts
import { createMailClient } from "mailwicket";

const mail = createMailClient({ url: "http://127.0.0.1:3860", key });
await mail.send(
  { from: "Shop <orders@shop.test>", to: "ana@example.test", subject: "Your order", text: "It is on its way." },
  { idempotencyKey: "order-1001" },
);
```

The [HTTP API](docs/http-api.md) describes every call and error.

## Before you put it on the internet

- Put a proxy with TLS in front, and let the internet reach only the exact path `/v1/feedback/ses/<provider>`. A rule for everything that starts with `/v1/feedback/` is not safe in every proxy: `/v1/feedback/../admin` starts with it too. Your apps can use a private address.
- Give each app its own key, with the few senders it needs and a limit close to what it sends. That is what a stolen key can do.
- Give the database login to nobody else. Message bodies and passwords are encrypted there, but addresses and subjects are not.
- Back up `MAIL_ENCRYPTION_KEY` apart from the database. Without it, provider passwords and waiting messages cannot be read.

## Limits

- **A message can arrive twice.** When the provider takes a message and its answer is lost, or the server is killed at that moment, nobody can tell whether it was sent. A message with a lost answer is tried once more, then shown as `failed` with `unconfirmed`. Over Amazon SES that is every request that timed out or was cut off, since nobody can tell whether it had left. A short outage of that kind can fail messages that were never sent: look for them and send them again. Copies sent over SMTP have the same `Message-ID`. The same can happen when the database cannot be reached just after a message was sent, or when two servers share one database and an attempt runs very long. Sending a failed `unconfirmed` message again can also make a second copy.
- **An error does not always mean a message was refused.** If the database accepts a message and that answer is lost, your app gets an error although the message is queued. Send an idempotency key and repeat the call: it becomes one message.
- **Some complaints name nobody.** Amazon SES often says only at which domain somebody complained. When a message had several recipients there, the complaint is recorded and counts against the key, but no address is suppressed. Send one message per person to avoid this.
- **It has not been run against a real Amazon SES account yet.** The tests use a stand-in that answers as Amazon's documentation describes.
- **It does not set up your domain,** and does not check its DNS records.
- **An inline `svg`, `math`, `template` or `noscript` in a template must be plain.** When its closing tag also stands inside a comment, a style or an attribute in it, browsers may read what follows differently from this server, and a value there may not be safe. Only the admin key can save templates.
- **There are no marketing features:** no lists, unsubscribe pages, schedules, or open and click tracking.
- **Your app is not called back.** Read a message to see what became of it.
- **Amazon SES needs a fixed access key.** Roles are not supported. China regions are not either.
- **Addresses with quotes or letters outside ASCII before the `@` are refused.** International domains work.
- **There is no web interface,** and one admin key.

## When to use something else

| If you want | Look at |
|---|---|
| Newsletters and lists | [listmonk](https://github.com/knadh/listmonk) |
| To run the mail server too, with no provider | [Postal](https://github.com/postalserver/postal) |
| A dashboard on top of Amazon SES | [useSend](https://github.com/usesend/useSend) |
| Nothing to run | [Resend](https://resend.com) or [Postmark](https://postmarkapp.com) |
| One app with one provider | [Nodemailer](https://nodemailer.com) in that app |

mailwicket is for a small install that wants limits on each key, a queue and a suppression list in its own Postgres, and little else.

## Development

You need [Bun](https://bun.sh) 1.4.2 or later, Docker and `openssl`.

```sh
bun install
bun run typecheck
bun run lint
bun run test         # starts and removes its own Postgres and mailboxes; uses ports 3863 to 3869
bun run build        # builds the client into client/dist
bun run migrations   # writes the SQL for a change in server/schema/tables.ts
```

## License

[Apache-2.0](LICENSE).
