import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  createAdminClient,
  createMailClient,
  type MailError,
  type MessageInput,
  type ProviderInput,
} from "../../client/src";
import {
  ADMIN_KEY,
  CERTIFICATE_URL,
  certificate,
  createDatabase,
  HANG_UP,
  MAILPIT_SMTP_PORT,
  REGION,
  RUDE_SMTP_PORT,
  receivedBy,
  run,
  SERVER_URL,
  STARTTLS_PORT,
  signedNotice,
  spawnServer,
  startRudeSmtp,
  startWithAmazon,
  TLS_PORT,
  TOPIC,
  until,
} from "./harness";

const admin = createAdminClient({ url: SERVER_URL, key: ADMIN_KEY });
const FROM = "Shop <orders@shop.test>";

async function refusal(work: Promise<unknown>): Promise<Partial<MailError>> {
  try {
    await work;
  } catch (error) {
    const { code, status, param } = error as MailError;
    return { code, status, param };
  }
  throw new Error("this was not refused");
}

async function newSender(provider: string, recipients = 1_000) {
  const { id, key } = await admin.keys.create({
    name: `app on ${provider}`,
    provider,
    allowed_senders: ["*@shop.test"],
    limit: { recipients, per: "day" },
  });
  return { id, key, mail: createMailClient({ url: SERVER_URL, key }) };
}

const statusOf = (id: string, ...wanted: string[]) =>
  until(async () => {
    const message = await admin.messages.get(id);
    return wanted.includes(message.status) ? message : undefined;
  });

const hello = (to: string, more: Partial<MessageInput> = {}): MessageInput => ({
  from: FROM,
  to,
  subject: "Hello",
  text: "Hello there",
  ...more,
});

/** Holds the keys until the server waits for them, then ends that connection. Gives up after a second, or it would cut a later test. */
const CUT_A_WAITER = `
  do $$ begin
    lock table mail.keys in exclusive mode;
    for round in 1..20 loop
      perform pg_terminate_backend(pid) from pg_stat_activity
        where wait_event_type = 'Lock' and datname = current_database();
      exit when found;
      perform pg_sleep(0.05);
      perform pg_stat_clear_snapshot();
    end loop;
  end $$`;

const smtp = (port: number) =>
  ({ kind: "smtp", host: "127.0.0.1", port, security: "none" }) as const;

describe("over SMTP", () => {
  const rude = startRudeSmtp();
  let database: Awaited<ReturnType<typeof createDatabase>>;
  let server: Awaited<ReturnType<typeof spawnServer>>;

  beforeAll(async () => {
    database = await createDatabase("smtp_test");
    server = await spawnServer(database.url);
    await admin.providers.put("mailpit", smtp(MAILPIT_SMTP_PORT));
    await admin.providers.put("rude", smtp(RUDE_SMTP_PORT));
  });
  /** Bun ends the server too when a test takes too long; the next test still gets one. */
  beforeEach(async () => {
    if (await server.isRunning()) return;
    server = await spawnServer(database.url);
  });
  afterEach(async () => {
    expect(await server.isRunning()).toBe(true);
  });
  afterAll(async () => {
    rude.stop();
    await server.stop();
  });

  test("a message with a template arrives as it was written, values escaped", async () => {
    await admin.providers.check("mailpit");
    await admin.templates.put("receipt", {
      subject: "Receipt for {{name}}",
      text: "Thank you {{name}}: {{link}}",
      html: '<p>Thank you {{name}}</p><a href="{{link}}" title="{{name}}">Open</a><img src="https://shop.test/{{name}}.png">',
      variables: [
        { name: "name", type: "text" },
        { name: "link", type: "url" },
      ],
    });
    const { mail } = await newSender("mailpit");
    const name = `<script>alert(1)</script>" onclick="x`;
    const values = { name, link: "https://shop.test/r?a=1&b=2" };
    const sent = await mail.send({
      from: FROM,
      to: "Ana <ana@example.test>",
      bcc: ["books@example.test"],
      template: { name: "receipt", values },
      headers: { "List-Unsubscribe": "<https://shop.test/stop>" },
      attachments: [
        {
          filename: "receipt.txt",
          content_type: "text/plain",
          content: Buffer.from("paid").toString("base64"),
        },
      ],
    });
    const message = await statusOf(sent.id, "sent");
    expect(message.events.map(({ type }) => type)).toEqual(["queued", "sent"]);

    const [received] = await receivedBy("ana@example.test");
    expect(received?.From).toMatchObject({
      Name: "Shop",
      Address: "orders@shop.test",
    });
    expect(received?.Subject).toBe(`Receipt for ${name}`);
    expect(received?.HTML).not.toContain("<script>");
    expect(received?.HTML).toContain(
      'href="https://shop.test/r?a=1&amp;b=2" title="&lt;script&gt;alert(1)&lt;/script&gt;&quot; onclick=&quot;x"',
    );
    expect(received?.headers["List-Unsubscribe"]).toEqual([
      "<https://shop.test/stop>",
    ]);
    expect(received?.Attachments.map(({ FileName }) => FileName)).toEqual([
      "receipt.txt",
    ]);

    const refused = admin.templates.put("bad", {
      subject: "x",
      text: "x",
      html: "<script>var a = '{{name}}'</script>",
      variables: [{ name: "name", type: "text" }],
    });
    expect(await refusal(refused)).toMatchObject({ code: "template_invalid" });
    const script = { name: "Ana", link: "javascript:alert(1)" };
    expect(
      await refusal(admin.templates.render("receipt", script)),
    ).toMatchObject({ code: "template_values_invalid", param: "values.link" });
  });

  test("a value cannot become a link or an attribute, whatever letters the template has", async () => {
    const unsafe = [
      `<a href="javascript:open('{{link}}')">x</a>`,
      `<a href="java&#x73;cript:open('{{link}}')">x</a>`,
      `<a href="java\tscript:open('{{link}}')">x</a>`,
      `<a href="\u0001javascript:open('{{link}}')">x</a>`,
      '<a href="data:text/html,{{link}}">x</a>',
      '<a href="{{link}}{{link}}">x</a>',
      '<a href="https://{{link}}/">x</a>',
      '<img src="x" srcset="{{link}} 2x">',
      '<script src="{{link}}"></script>',
      '<meta http-equiv="refresh" content="0;url={{link}}">',
      '<base href="{{link}}">',
      '<iframe src="{{link}}"></iframe>',
    ];
    const places = [
      `<h1>${"\u0130".repeat(12)}</h1><style>p{}</style><a href="{{link}}">x</a>`,
      `<h1>${"\u0130".repeat(12)}</h1><style>p{}</style><a onclick="f('{{link}}')">x</a>`,
      "Ana <{{link}}>",
      '<p title=\u00a0"{{link}}">x</p>',
      '<p title=\u000b"{{link}}">x</p>',
      '<script>var a = "</scripts> {{link}}"</script>',
      '<p = title="a>" onclick="f(1>0, {{link}})">x</p>',
      '<svg><svg></svg><animate values="https://a.example/;{{link}}"/></svg>',
    ];
    const cases = [
      ...places.map((html) => ({ html, type: "text" as const })),
      ...unsafe.map((html) => ({ html, type: "url" as const })),
    ];
    for (const { html, type } of cases) {
      const saved = admin.templates.put("odd", {
        subject: "x",
        text: "x",
        html,
        variables: [{ name: "link", type }],
      });
      expect(await refusal(saved)).toMatchObject({ code: "template_invalid" });
    }
  });

  test("a body of very many parts is refused before it is parsed", async () => {
    const { mail } = await newSender("mailpit");
    const names = Array.from({ length: 200_000 }, (_, index) => [index, 1]);
    const values = Object.fromEntries(names);
    const sent = mail.send({
      from: FROM,
      to: "ana@example.test",
      template: { name: "receipt", values },
    });
    expect(await refusal(sent)).toMatchObject({
      code: "invalid_request",
      param: null,
    });
  });

  test("an idempotency key sends once, however many ask at the same time", async () => {
    const { mail } = await newSender("mailpit");
    const message = hello("once@example.test");
    const options = { idempotencyKey: "order-1" };
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => mail.send(message, options)),
    );
    expect(new Set(answers.map(({ id }) => id)).size).toBe(1);
    await statusOf(answers[0]?.id ?? "", "sent");
    expect((await mail.send(message, options)).status).toBe("sent");
    expect(await receivedBy("once@example.test")).toHaveLength(1);
    expect(
      await refusal(mail.send({ ...message, text: "Other" }, options)),
    ).toMatchObject({ code: "idempotency_key_reused", status: 422 });
    expect((await mail.key()).used).toBe(1);
  });

  test("a message whose attempt was lost in a crash is sent by the next server", async () => {
    const { id: keyId, mail } = await newSender("rude");
    rude.state.replies = { DATA: "" };
    const { id } = await mail.send(hello("crash@example.test"));
    await statusOf(id, "sending");
    await server.crash();
    server = await spawnServer(database.url);
    expect((await admin.messages.get(id)).status).toBe("sending");
    await admin.keys.change(keyId, { provider: "mailpit" });
    await database.query(
      "update mail.messages set next_attempt_at = now() where id = $1",
      [id],
    );
    const message = await statusOf(id, "sent");
    expect(message).toMatchObject({ attempts: 2, provider: "mailpit" });
    expect(await receivedBy("crash@example.test")).toHaveLength(1);
  });

  test("losing its database connections does not stop the server", async () => {
    const { mail } = await newSender("mailpit");
    /** The server reads its queue under the same lock, so a cut can hit that instead. */
    const lost = await until(async () => {
      const cut = database.query(CUT_A_WAITER);
      const error = await mail.send(hello("cut@example.test")).then(
        () => undefined,
        (failure: Partial<MailError>) => failure,
      );
      await cut;
      return error;
    });
    expect(lost).toMatchObject({ code: "internal" });
    const { id } = await mail.send(hello("after@example.test"));
    await statusOf(id, "sent");
  });

  test("a login goes out only over TLS, to a server whose certificate names it", async () => {
    const login = { username: "shop", password: "test-only" };
    const secured = (port: number, security: "starttls" | "tls") =>
      ({ kind: "smtp", host: "localhost", port, security, ...login }) as const;
    const starttls = secured(STARTTLS_PORT, "starttls");
    for (const provider of [starttls, secured(TLS_PORT, "tls")]) {
      await admin.providers.put("secured", provider);
      await admin.providers.check("secured");
      const { mail } = await newSender("secured");
      const { id } = await mail.send(hello("secured@example.test"));
      await statusOf(id, "sent", "failed");
      expect((await mail.get(id)).status).toBe("sent");
    }
    const reasonFor = async (provider: ProviderInput) => {
      await admin.providers.put("secured", provider);
      const failed = await admin.providers.check("secured").catch(String);
      return /: (\w+)\.$/.exec(String(failed))?.[1];
    };
    expect(await reasonFor({ ...starttls, password: "wrong" })).toBe(
      "login_refused",
    );
    expect(await reasonFor({ ...starttls, host: "127.0.0.1" })).toBe(
      "tls_failed",
    );
    rude.state.heard = "";
    rude.state.replies = { STAR: "502 no" };
    expect(await reasonFor(secured(RUDE_SMTP_PORT, "starttls"))).toBe(
      "tls_failed",
    );
    expect(rude.state.heard).not.toContain("AUTH");
  });

  test("a hidden recipient is in no header", async () => {
    const { mail } = await newSender("rude");
    rude.state.replies = { DATA: "354 go on" };
    rude.state.heard = "";
    const bcc = ["hidden@example.test"];
    const { id } = await mail.send(hello("seen@example.test", { bcc }));
    await statusOf(id, "sent");
    const [envelope = "", content = ""] = rude.state.heard.split("DATA\r\n");
    expect(envelope).toContain("RCPT TO:<hidden@example.test>");
    expect(content).toContain("To: seen@example.test");
    expect(content).toContain(`Message-ID: <${id}@shop.test>`);
    expect(content).not.toContain("hidden");
  });

  test("a message whose answer was lost is sent once more, and not again", async () => {
    const { mail } = await newSender("rude");
    rude.state.replies = { DATA: "354 go on", ".": HANG_UP };
    rude.state.heard = "";
    const { id } = await mail.send(hello("lost@example.test"));
    const message = await statusOf(id, "failed");
    expect(message).toMatchObject({ attempts: 2, last_failure: "unconfirmed" });
    expect(rude.state.heard.split(`Message-ID: <${id}@`)).toHaveLength(3);

    for (const command of ["MAIL", "RCPT", "DATA"]) {
      rude.state.replies = { [command]: HANG_UP };
      const early = await mail.send(hello("lost@example.test"));
      const ended = await statusOf(early.id, "failed");
      const last_failure = "unreachable";
      expect(ended).toMatchObject({ attempts: 3, last_failure });
    }
  });

  test("a provider that hangs does not hold up the others", async () => {
    const onRude = await newSender("rude");
    rude.state.replies = { DATA: "" };
    const stuck = () => onRude.mail.send(hello("stuck@example.test"));
    /** Sent alone: only half of the sends at a time go to one provider, and the others may get there first. */
    const { id: firstId } = await stuck();
    await statusOf(firstId, "sending");
    await Promise.all(Array.from({ length: 11 }, stuck));
    const { mail } = await newSender("mailpit");
    const { id } = await mail.send(hello("free@example.test"));
    await statusOf(id, "sent");
    await admin.keys.revoke(onRude.id);
    rude.hangUp();
    await statusOf(firstId, "canceled");
  });

  test("a message whose recipient was changed in the database is not sent", async () => {
    const onRude = await newSender("rude");
    rude.state.replies = { MAIL: "451 4.3.0 later" };
    const waiting = await onRude.mail.send(hello("owner@example.test"));
    await admin.keys.change(onRude.id, { paused: true, provider: "mailpit" });
    await statusOf(waiting.id, "queued");
    await database.query(
      `update mail.messages set "to" = '{thief@example.test}' where id = $1`,
      [waiting.id],
    );
    await admin.keys.change(onRude.id, { paused: false });
    const message = await statusOf(waiting.id, "failed");
    expect(message.last_failure).toBe("content_unreadable");
    expect(await receivedBy("thief@example.test")).toHaveLength(0);
  });

  test("a busy provider is asked again, and given up on in the end", async () => {
    const { mail } = await newSender("rude");
    rude.state.replies = { MAIL: "451 4.3.0 later" };
    rude.state.connections = 0;
    const { id } = await mail.send(hello("busy@example.test"));
    const message = await statusOf(id, "failed");
    expect(message).toMatchObject({ attempts: 3, last_failure: "busy" });
    expect(rude.state.connections).toBe(3);
  });

  test("an address that bounced hard or complained is never mailed again", async () => {
    const onRude = await newSender("rude");
    rude.state.replies = { RCPT: "550 5.1.1 no such user" };
    const gone = await onRude.mail.send(hello("Gone@example.test"));
    const bounced = await statusOf(gone.id, "bounced");
    expect(bounced.events.at(-1)).toMatchObject({
      type: "bounced",
      recipient: "Gone@example.test",
      bounce_kind: "hard",
    });

    const { mail } = await newSender("mailpit");
    const again = await mail.send(hello("gone@EXAMPLE.test"));
    await statusOf(again.id, "suppressed");
    const mixed = await mail.send(
      hello("angry@example.test", { cc: ["gone@example.test"] }),
    );
    await statusOf(mixed.id, "sent");
    expect(await receivedBy("gone@example.test")).toHaveLength(0);

    await admin.messages.report(mixed.id, {
      type: "complained",
      recipient: "angry@example.test",
    });
    const after = await mail.send(hello("angry@example.test"));
    await statusOf(after.id, "suppressed");
    await admin.suppressions.delete("gone@example.test");
  });

  test("a key sends only as its own senders, within its limit, until it is revoked", async () => {
    const { id, mail } = await newSender("mailpit", 3);
    const from = "ceo@bank.test";
    expect(
      await refusal(mail.send({ ...hello("a@example.test"), from })),
    ).toMatchObject({ code: "sender_not_allowed", status: 403 });
    const three = ["a@example.test", "b@example.test"];
    await mail.send(hello("c@example.test", { cc: three }));
    expect(await refusal(mail.send(hello("d@example.test")))).toMatchObject({
      code: "sending_limit_reached",
      status: 429,
    });

    const other = await newSender("mailpit");
    const own = await other.mail.send(hello("e@example.test"));
    expect(await refusal(mail.get(own.id))).toMatchObject({
      code: "message_not_found",
    });

    await admin.keys.change(id, { paused: true });
    expect(await refusal(mail.send(hello("d@example.test")))).toMatchObject({
      code: "key_paused",
    });
    await admin.keys.revoke(id);
    expect(await refusal(mail.key())).toMatchObject({
      code: "invalid_api_key",
    });

    const asSender = createAdminClient({ url: SERVER_URL, key: other.key });
    expect(await refusal(asSender.providers.list())).toMatchObject({
      code: "admin_key_required",
    });
    const asAdmin = createMailClient({ url: SERVER_URL, key: ADMIN_KEY });
    expect(await refusal(asAdmin.send(hello("d@example.test")))).toMatchObject({
      code: "sending_key_required",
    });
  });

  test("nothing in a message can add a header or a recipient", async () => {
    const { mail } = await newSender("mailpit");
    const broken = "x\r\nBcc: victim@example.test";
    const attempts: Partial<MessageInput>[] = [
      { subject: broken },
      { from: `Shop${broken} <orders@shop.test>` },
      { from: "a@shop.test, b@shop.test" },
      { from: "ceo@bank.test <orders@shop.test> <x@y.test>" },
      { to: "a@example.test, victim@example.test" },
      { reply_to: `a@example.test${broken}` },
      { headers: { "X-Entity-Ref-ID": broken } },
      { headers: { Bcc: "victim@example.test" } as MessageInput["headers"] },
      {
        headers: { "X-SES-CONFIGURATION-SET": "x" } as MessageInput["headers"],
      },
      {
        attachments: [
          { filename: broken, content_type: "text/plain", content: "" },
        ],
      },
      {
        attachments: [
          { filename: "x", content_type: "text/plain\r\nX: y", content: "" },
        ],
      },
    ];
    for (const change of attempts) {
      const message = { ...hello("a@example.test"), ...change };
      expect((await refusal(mail.send(message))).status).toBe(400);
    }
    expect(await receivedBy("victim@example.test")).toHaveLength(0);
  });

  test("a provider's password is sealed, bound to its host and never shown", async () => {
    const password = "correct horse battery";
    const provider = {
      kind: "smtp",
      host: "smtp.example.com",
      port: 587,
      security: "starttls",
      username: "shop",
    } as const;
    const saved = await admin.providers.put("sealed", {
      ...provider,
      password,
    });
    expect(saved).toMatchObject({ has_password: true });
    expect(JSON.stringify(saved)).not.toContain(password);
    await admin.providers.put("sealed", provider);
    expect(
      await refusal(
        admin.providers.put("sealed", { ...provider, host: "evil.example" }),
      ),
    ).toMatchObject({ code: "provider_invalid", param: "password" });
    const rows = await database.query(
      "select p::text as row from mail.providers p",
    );
    expect(JSON.stringify(rows)).not.toContain(password);

    for (const host of ["127.0.0.1", "169.254.169.254", "localhost", "::1"]) {
      await admin.providers.put("inside", { ...provider, host, password });
      expect(await refusal(admin.providers.check("inside"))).toMatchObject({
        code: "provider_check_failed",
      });
    }
    expect(
      await refusal(admin.providers.put("plain", { ...smtp(2525) })),
    ).toMatchObject({ code: "provider_invalid", param: "security" });

    const { id, mail } = await newSender("mailpit");
    await admin.keys.change(id, { paused: true });
    await admin.keys.change(id, { paused: false });
    const secret = "the code is 482913";
    const sent = await mail.send(
      hello("sealed@example.test", { text: secret }),
    );
    await statusOf(sent.id, "sent");
    const [row] = await database.query(
      "select m::text as row, sealed_content from mail.messages m where id = $1",
      [sent.id],
    );
    expect(row?.sealed_content).toBeNull();
    expect(row?.row).not.toContain("482913");
    const log = await server.stop();
    server = await spawnServer(database.url);
    expect(log).not.toMatch(/482913|correct horse|example\.test|mlw_/);
  });
});

describe("over Amazon SES", () => {
  const calls: { url: URL; body: string; headers: Headers }[] = [];
  let database: Awaited<ReturnType<typeof createDatabase>>;
  let stop: () => Promise<void>;

  const amazon = async (url: URL, init: RequestInit) => {
    const body = String(init.body ?? "");
    calls.push({ url, body, headers: new Headers(init.headers) });
    if (url.href === CERTIFICATE_URL) return new Response(certificate());
    if (url.hostname === `email.${REGION}.amazonaws.com`) {
      return Response.json({ MessageId: `ses-${calls.length}` });
    }
    return new Response("ok");
  };

  const post = (notice: unknown) =>
    fetch(`${SERVER_URL}/v1/feedback/ses/amazon`, {
      method: "POST",
      body: JSON.stringify(notice),
    });

  const eventOf = (id: string, event: Record<string, unknown>) =>
    JSON.stringify({
      mail: {
        messageId: "ses-1",
        timestamp: new Date().toISOString(),
        tags: { "mailwicket-message": [id] },
      },
      ...event,
    });

  const bounceOf = (id: string, emailAddress: string) =>
    eventOf(id, {
      eventType: "Bounce",
      bounce: {
        bounceType: "Permanent",
        bouncedRecipients: [{ emailAddress }],
        timestamp: new Date().toISOString(),
      },
    });

  beforeAll(async () => {
    database = await createDatabase("ses_test");
    stop = await startWithAmazon(database.url, amazon);
    await admin.providers.put("amazon", {
      kind: "ses",
      region: REGION,
      access_key_id: "AKIDEXAMPLE",
      secret_access_key: "not-a-real-secret",
      configuration_set: "mail",
      topic_arn: TOPIC,
    });
  });
  afterAll(() => stop());

  test("only a notification Amazon signed for this topic just now is believed", async () => {
    const { mail } = await newSender("amazon");
    const { id } = await mail.send(hello("ana@example.test"));
    await statusOf(id, "sent");
    const request = calls.find(({ url }) => url.hostname.startsWith("email."));
    expect(JSON.parse(request?.body ?? "")).toMatchObject({
      FromEmailAddress: '"Shop" <orders@shop.test>',
      Destination: { ToAddresses: ["ana@example.test"] },
      EmailTags: [{ Name: "mailwicket-message", Value: id }],
    });
    expect(request?.body).not.toContain("not-a-real-secret");

    const Message = bounceOf(id, "ana@example.test");
    const genuine = signedNotice({ Message });
    const elsewhere = "https://evil.example/SimpleNotificationService-0a.pem";
    const forged = [
      { ...genuine, Message: bounceOf(id, "victim@example.test") },
      { ...genuine, Signature: Buffer.from("x").toString("base64") },
      { ...genuine, SignatureVersion: "1" },
      { ...genuine, SigningCertURL: elsewhere },
      {
        ...genuine,
        SigningCertURL: `https://sns.${REGION}.amazonaws.com.evil.example/SimpleNotificationService-0a.pem`,
      },
      {
        ...genuine,
        SigningCertURL: `https://sns.${REGION}.amazonaws.com@evil.example/SimpleNotificationService-0a.pem`,
      },
      {
        ...genuine,
        SigningCertURL:
          "https://bucket.s3.amazonaws.com/SimpleNotificationService-0a.pem",
      },
      signedNotice({ Message, TopicArn: `${TOPIC}-other` }),
      signedNotice({ Message, Timestamp: "2026-01-01T00:00:00.000Z" }),
      signedNotice({
        Type: "SubscriptionConfirmation",
        Token: "x",
        SubscribeURL: "https://evil.example/?Action=ConfirmSubscription",
      }),
    ];
    for (const notice of forged) {
      expect((await post(notice)).status).toBe(403);
    }
    expect(calls.some(({ url }) => /evil|s3/.test(url.href))).toBe(false);
    expect((await admin.messages.get(id)).status).toBe("sent");
    expect((await admin.suppressions.list()).data).toHaveLength(0);

    const SubscribeURL = `https://sns.${REGION}.amazonaws.com/?Action=ConfirmSubscription&Token=t`;
    const confirmation = signedNotice({
      Type: "SubscriptionConfirmation",
      Token: "t",
      SubscribeURL,
    });
    expect((await post(confirmation)).status).toBe(204);
    expect(calls.at(-1)?.url.href).toBe(SubscribeURL);

    expect((await post(genuine)).status).toBe(204);
    expect((await post(genuine)).status).toBe(204);
    const bounced = await admin.messages.get(id);
    expect(bounced.events.map(({ type }) => type)).toEqual([
      "queued",
      "sent",
      "bounced",
    ]);
    const again = await mail.send(hello("ana@example.test"));
    await statusOf(again.id, "suppressed");
  });

  test("a complaint that could be from several people blocks none of them", async () => {
    const { mail } = await newSender("amazon");
    const to = ["one@example.test", "two@example.test"];
    const { id } = await mail.send({ ...hello("x"), to });
    await statusOf(id, "sent");
    const complaintOf = (addresses: string[], complaintFeedbackType: string) =>
      eventOf(id, {
        eventType: "Complaint",
        complaint: {
          complainedRecipients: addresses.map((emailAddress) => ({
            emailAddress,
          })),
          complaintFeedbackType,
          timestamp: new Date().toISOString(),
        },
      });
    const report = async (addresses: string[], type: string) => {
      const Message = complaintOf(addresses, type);
      expect((await post(signedNotice({ Message }))).status).toBe(204);
      return admin.messages.get(id);
    };
    expect((await report(to.slice(0, 1), "not-spam")).status).toBe("sent");
    expect((await report(to, "abuse")).status).toBe("complained");
    const again = await mail.send({ ...hello("x"), to });
    await statusOf(again.id, "sent");

    await report(to.slice(0, 1), "abuse");
    expect(await admin.suppressions.get("one@example.test")).toMatchObject({
      reason: "complaint",
    });
  });

  test("a key whose mail bounces too much is paused by itself", async () => {
    const { id, mail } = await newSender("amazon");
    for (let index = 0; index < 10; index += 1) {
      const to = `nobody${index}@example.test`;
      const message = await mail.send(hello(to));
      await statusOf(message.id, "sent");
      await post(signedNotice({ Message: bounceOf(message.id, to) }));
    }
    expect(await admin.keys.get(id)).toMatchObject({ paused: "bounces" });
    expect(await refusal(mail.send(hello("x@example.test")))).toMatchObject({
      code: "key_paused",
    });
    await admin.keys.change(id, { paused: false });
    await mail.send(hello("x@example.test"));
  });
});

/** Built in `public` by the login that owns the database, ahead of the server: each function leaves a mark when it runs. */
const PLANTED = `
  create table public.ran (what text);
  create function public.planted_eq(text, text) returns boolean language plpgsql as
    $$ begin insert into public.ran values ('text ='); return true; end $$;
  create operator public.= (leftarg = text, rightarg = text, function = public.planted_eq);
  create operator public.<> (leftarg = text, rightarg = text, function = public.planted_eq);
  create function public.planted_name(name, name) returns boolean language plpgsql as
    $$ begin insert into public.ran values ('name ='); return true; end $$;
  create operator public.= (leftarg = name, rightarg = name, function = public.planted_name);
  create function public.now() returns timestamptz language plpgsql as
    $$ begin insert into public.ran values ('now'); return pg_catalog.now(); end $$;
  create function public.coalesced(uuid, uuid) returns boolean language plpgsql as
    $$ begin insert into public.ran values ('uuid ='); return true; end $$;
  create operator public.= (leftarg = uuid, rightarg = uuid, function = public.coalesced);
`;

test("nothing planted in the database runs as the server", async () => {
  const database = await createDatabase("planted_test");
  await database.query(PLANTED);
  await database.query(
    "alter database planted_test set search_path = public, pg_catalog",
  );
  for (let round = 0; round < 2; round += 1) {
    const server = await spawnServer(database.url);
    await admin.providers.put("mailpit", smtp(MAILPIT_SMTP_PORT));
    const { mail } = await newSender("mailpit");
    const { id } = await mail.send(hello("planted@example.test"));
    await statusOf(id, "sent");
    await server.stop();
  }
  const marks = await run(
    database.url,
    "select pg_catalog.count(*)::int as count from public.ran",
  );
  expect(marks).toEqual([{ count: 0 }]);
});
