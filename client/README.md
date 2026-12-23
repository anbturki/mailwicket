# mailwicket

The TypeScript client for [mailwicket](https://github.com/anbturki/mailwicket), an email service you run in front of your own SMTP server or Amazon SES. It runs on Node 22.12 or later and on Bun.

```sh
npm install mailwicket@next
```

```ts
import { createMailClient, MailError } from "mailwicket";

const mail = createMailClient({
  url: "http://127.0.0.1:3860",
  key: process.env.MAIL_KEY ?? "",
});

try {
  const message = await mail.send(
    {
      from: "Shop <orders@shop.test>",
      to: "ana@example.test",
      subject: "Your order",
      text: "It is on its way.",
    },
    { idempotencyKey: "order-1001" },
  );
  console.log(message.id, message.status);
} catch (error) {
  if (error instanceof MailError) console.error(error.code, error.requestId);
}
```

| Call | What it does |
|---|---|
| `send(message, { idempotencyKey })` | Queues a message |
| `get(id)` | One message, with its events |
| `list({ limit, cursor })` | This key's messages, newest first |
| `cancel(id)` | Stops a message that is still waiting |
| `key()` | This key's senders, limit and use |

`createAdminClient({ url, key })` takes the admin key and manages `providers`, `keys`, `templates`, `messages` and `suppressions`. Keep that key on your servers.
