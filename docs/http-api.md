# HTTP API

Send your key with every call: `Authorization: Bearer <key>`. Bodies and answers are JSON, and times are in UTC.

## Send

`POST /v1/messages` with a sending key answers `202` and the message, which is then in the queue.

| Field | |
|---|---|
| `from` | `you@example.com` or `Your Name <you@example.com>`. One the key may use. |
| `to` | One address, or a list |
| `cc`, `bcc` | Lists. A message has at most 50 recipients in all. |
| `reply_to` | One address |
| `subject`, `text` | Required without a template |
| `html` | Optional |
| `template` | `{"name", "version", "values"}` in place of `subject`, `text` and `html`. The newest version when `version` is left out. |
| `headers` | Any of `In-Reply-To`, `References`, `List-Id`, `List-Unsubscribe`, `List-Unsubscribe-Post`, `Auto-Submitted` and `X-Entity-Ref-ID` |
| `attachments` | A list of `{"filename", "content_type", "content"}`, the content in Base64 |

**Idempotency.** Send an `Idempotency-Key` header of up to 255 characters. The same key with the same message answers the first one again, with `idempotent-replayed: true`. The same key with a different message is refused. A key is remembered as long as its message is kept.

| Call | |
|---|---|
| `GET /v1/messages` | This key's messages, newest first |
| `GET /v1/messages/<id>` | One message, with its events |
| `POST /v1/messages/<id>/cancel` | Stops a message that is still `queued` |
| `GET /v1/key` | This key's senders, limit and use |

### Status

| Status | |
|---|---|
| `queued` | Waits for its next attempt, at `next_attempt_at` |
| `sending` | Is being handed to the provider |
| `sent` | The provider took it |
| `delayed`, `delivered` | The provider reported so |
| `bounced`, `complained` | A recipient's server refused it, or a recipient marked it as spam |
| `failed` | Not sent. `last_failure` says why. |
| `suppressed` | Not sent: every `to` address was suppressed |
| `canceled` | Canceled by you, or its key was revoked |

A message with several recipients shows the worst that was reported. Its events name each recipient.

`last_failure` is `unreachable`, `timeout`, `address_refused` (a private address that is not in `MAIL_PRIVATE_SMTP_HOSTS`), `tls_failed`, `login_refused`, `busy`, `refused`, `content_unreadable` (the encryption key or the stored message changed), `interrupted`, or `unconfirmed`: the message was handed over and no answer came, so it may have arrived.

## Set up

These calls take the admin key.

### Providers

| Call | |
|---|---|
| `PUT /v1/admin/providers/<name>` | Adds or changes one |
| `GET /v1/admin/providers`, `GET .../<name>` | Never shows a password or secret |
| `POST /v1/admin/providers/<name>/check` | Connects and signs in, and sends nothing |
| `DELETE /v1/admin/providers/<name>` | Refused while a key uses it |

- SMTP: `{"kind":"smtp", "host", "port", "security", "username", "password"}`. `security` is `starttls`, `tls`, or `none` for a host in `MAIL_PRIVATE_SMTP_HOSTS` and without a login.
- Amazon SES: `{"kind":"ses", "region", "access_key_id", "secret_access_key", "configuration_set", "topic_arn"}`. The last two are for delivery events.

Leave the password out to keep the saved one. If you change where it is sent or as whom, give it again.

### Keys

`POST /v1/admin/keys` answers the key once:

```json
{
  "name": "my app",
  "provider": "main",
  "allowed_senders": ["orders@example.com", "*@news.example.com"],
  "limit": { "recipients": 1000, "per": "day" },
  "expires_at": null
}
```

- `limit.per` is `hour` or `day`, from the start of the hour or day in UTC. Every recipient of an accepted message counts, whether or not it is sent.
- `PATCH /v1/admin/keys/<id>` changes any of these, or `paused`. Waiting messages move with the key to a new provider. The messages of a paused key wait.
- `DELETE /v1/admin/keys/<id>` revokes the key and cancels its waiting messages.
- `GET /v1/admin/keys` and `GET /v1/admin/keys/<id>` show `used` and `paused`, which is `bounces`, `complaints` or `admin`.

### Templates

`PUT /v1/admin/templates/<name>` saves a new version:

```json
{
  "subject": "Receipt for {{name}}",
  "text": "Thank you {{name}}: {{link}}",
  "html": "<p>Thank you {{name}}</p><a href=\"{{link}}\">Open</a>",
  "variables": [
    { "name": "name", "type": "text", "default": "you" },
    { "name": "link", "type": "url" }
  ]
}
```

- A type is `text`, `number` or `url`. A variable without a `default` needs a value.
- In HTML a value is escaped. It may stand in text, in a quoted attribute that is only shown or measured, such as `title`, `alt` or `width`, and in the address of a link, an image or a form: at its start as a `url`, or anywhere after your own `https://host/`. All other places are refused.
- `POST /v1/admin/templates/<name>/render` with `{"values", "version"}` shows the result.
- `GET /v1/admin/templates` lists the newest versions, `GET .../<name>?version=1` shows one, and `DELETE` removes them all.

### Messages

`GET /v1/admin/messages` and `GET /v1/admin/messages/<id>` show every key's messages.

#### Report what happened

`POST /v1/admin/messages/<id>/events` records what your provider told you in another way, such as in a bounce email:

```json
{ "type": "bounced", "recipient": "ana@example.test", "bounce_kind": "hard" }
```

`type` is `delayed`, `delivered`, `bounced`, `complained` or `failed`. `bounce_kind` is `hard`, `soft` or `undetermined`, and goes with `bounced`. A hard bounce and a complaint suppress the address.

### Suppressions

| Call | |
|---|---|
| `GET /v1/admin/suppressions`, `GET .../<address>` | Who is not mailed, and why |
| `PUT /v1/admin/suppressions/<address>` | Adds one by hand |
| `DELETE /v1/admin/suppressions/<address>` | Removes one. After a complaint, do it only when the person asked for your mail again. |

The list holds for every key. A suppressed address is left out of a message, and the other recipients still get it.

## Provider events

`POST /v1/feedback/ses/<provider>` takes Amazon SNS notifications for an SES provider with a `topic_arn`. It needs no key: a notification counts only if Amazon signed it (signature version 2) for that topic within the last six hours.

## Lists

`limit` is 1 to 100, 20 when left out. `next_cursor` is the `cursor` of the next page, and `null` on the last one.

## Errors

An error is a [problem document](https://www.rfc-editor.org/rfc/rfc9457): `{"status", "code", "detail", "param"}`. Act on `code`; `param` names the field. Every answer has an `x-request-id`, which is also in the log.

| Status | Codes |
|---|---|
| 400 | `invalid_request`, also for a body of more than 10,000 fields, items and brackets |
| 401 | `invalid_api_key` |
| 403 | `admin_key_required`, `sending_key_required`, `key_paused`, `sender_not_allowed`, `feedback_refused` |
| 404 | `message_not_found`, `provider_not_found`, `key_not_found`, `template_not_found`, `suppression_not_found`, `not_found` |
| 405 | `method_not_allowed` |
| 408 | `request_timeout`: the body took longer than 30 seconds |
| 409 | `message_not_cancelable`, `in_use` |
| 413 | `request_too_large` |
| 422 | `idempotency_key_reused`, `provider_invalid`, `template_invalid`, `template_values_invalid` |
| 429 | `sending_limit_reached`, and `too_many_requests` when a key sends more than four of the largest messages at the same moment. Both with `retry-after` in seconds. |
| 500 | `internal` |
| 502 | `provider_check_failed` |
| 503 | `unavailable` |
