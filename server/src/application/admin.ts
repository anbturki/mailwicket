import type {
  NewSendingKey,
  Provider,
  ProviderInput,
  RenderedTemplate,
  SendingKey,
  SendingKeyChange,
  SendingKeyInput,
  Suppression,
  Template,
  TemplateInput,
  TemplateValues,
} from "../../../client/src/types";
import {
  KEY_HINT_LENGTH,
  PROVIDER_KIND,
  SES_REGIONS,
  SMTP_SECURITY,
} from "../constants";
import { AppError, found } from "../errors";
import { addressOf, comparable, senderRuleOf } from "./addresses";
import { type MailSender, SendError } from "./mail-sender";
import type {
  MailStore,
  ProviderSettings,
  SmtpSettings,
  StoredProvider,
} from "./mail-store";
import { isSameDestination, type ProviderSecrets } from "./provider-secrets";
import { checkTemplate, renderTemplate } from "./templates";

export interface AdminDeps {
  readonly store: MailStore;
  readonly secrets: ProviderSecrets;
  readonly senderFor: (provider: StoredProvider) => MailSender;
  /** Whether the owner of the server listed this SMTP server as private. */
  readonly isPrivateHost: (settings: SmtpSettings) => boolean;
  readonly newKey: () => { readonly key: string; readonly hash: Uint8Array };
  readonly newId: () => string;
}

export function shownProvider(provider: StoredProvider): Provider {
  const { name, settings, created_at, updated_at } = provider;
  const saved = { name, created_at, updated_at };
  if (settings.kind === PROVIDER_KIND.ses) return { ...saved, ...settings };
  return { ...saved, ...settings, has_password: settings.username !== null };
}

function providerInvalid(param: string, detail: string): never {
  throw new AppError("provider_invalid", { param, detail });
}

function settingsOf(input: ProviderInput): ProviderSettings {
  if (input.kind === PROVIDER_KIND.smtp) {
    const { kind, host, port, security, username } = input;
    return { kind, host, port, security, username: username ?? null };
  }
  const region = SES_REGIONS.find((known) => known === input.region);
  if (region === undefined) {
    providerInvalid("region", "Amazon SES does not send from this region.");
  }
  const { kind, access_key_id, configuration_set, topic_arn } = input;
  if (topic_arn !== undefined && topic_arn.split(":")[3] !== region) {
    providerInvalid("topic_arn", "The topic is in the provider's own region.");
  }
  return {
    kind,
    region,
    access_key_id,
    configuration_set: configuration_set ?? null,
    topic_arn: topic_arn ?? null,
  };
}

function sendersOf(rules: readonly string[]): readonly string[] {
  const kept = rules.map((text, index) => {
    const rule = senderRuleOf(text);
    if (rule !== null) return rule;
    throw new AppError("invalid_request", {
      param: `allowed_senders.${index}`,
      detail: "A sender is `you@example.com`, or `*@example.com`.",
    });
  });
  return [...new Set(kept)];
}

/** Suppressed addresses are kept as they are compared. */
function suppressedAddressOf(text: string): string {
  const address = addressOf(text);
  if (address !== null) return comparable(address);
  throw new AppError("invalid_request", {
    param: "address",
    detail: "`address` is one plain address, such as `you@example.com`.",
  });
}

function providerAdmin({ store, secrets, ...deps }: AdminDeps) {
  function checkSmtp(settings: SmtpSettings, password: string | undefined) {
    if (password !== undefined && settings.username === null) {
      providerInvalid("username", "A password needs a `username`.");
    }
    if (settings.security !== SMTP_SECURITY.none) return;
    if (!deps.isPrivateHost(settings)) {
      providerInvalid(
        "security",
        "`none` is only for a server listed in MAIL_PRIVATE_SMTP_HOSTS.",
      );
    }
    if (settings.username !== null) {
      providerInvalid("username", "A login is never sent without TLS.");
    }
  }

  /** The secret as given, or the saved one while it would go to the same place as the same user. */
  async function sealedSecretOf(
    name: string,
    settings: ProviderSettings,
    secret: string | undefined,
  ): Promise<string> {
    if (secret !== undefined) return secrets.seal(name, settings, secret);
    const isSmtp = settings.kind === PROVIDER_KIND.smtp;
    if (isSmtp && settings.username === null) {
      return secrets.seal(name, settings, "");
    }
    const saved = await store.provider(name);
    if (saved !== null && isSameDestination(saved.settings, settings)) {
      return saved.sealed_secret;
    }
    const param = isSmtp ? "password" : "secret_access_key";
    providerInvalid(param, `\`${param}\` is needed for these settings.`);
  }

  return {
    async saveProvider(name: string, input: ProviderInput): Promise<Provider> {
      const settings = settingsOf(input);
      const isSmtp = input.kind === PROVIDER_KIND.smtp;
      const secret = isSmtp ? input.password : input.secret_access_key;
      if (settings.kind === PROVIDER_KIND.smtp) checkSmtp(settings, secret);
      const sealed_secret = await sealedSecretOf(name, settings, secret);
      const saved = await store.saveProvider({ name, settings, sealed_secret });
      return shownProvider(saved);
    },
    async checkProvider(name: string): Promise<void> {
      const provider = found(await store.provider(name), "provider_not_found");
      try {
        await deps.senderFor(provider).check();
      } catch (cause) {
        const reason = cause instanceof SendError ? cause.failure : "unusable";
        const detail = `The provider did not accept the connection: ${reason}.`;
        throw new AppError("provider_check_failed", { detail, cause });
      }
    },
    async deleteProvider(name: string): Promise<void> {
      const outcome = await store.deleteProvider(name);
      if (outcome === "missing") throw new AppError("provider_not_found");
      if (outcome === "in_use") throw new AppError("in_use");
    },
  };
}

function keyAdmin({ store, ...deps }: AdminDeps) {
  async function requireProvider(name: string): Promise<void> {
    if ((await store.provider(name)) !== null) return;
    throw new AppError("provider_not_found", { param: "provider" });
  }

  return {
    async createKey(input: SendingKeyInput): Promise<NewSendingKey> {
      await requireProvider(input.provider);
      const { key, hash } = deps.newKey();
      const created = await store.createKey({
        ...input,
        id: deps.newId(),
        hash,
        hint: key.slice(-KEY_HINT_LENGTH),
        allowed_senders: sendersOf(input.allowed_senders),
        expires_at: input.expires_at ?? null,
      });
      return { ...created, key };
    },
    async changeKey(id: string, change: SendingKeyChange): Promise<SendingKey> {
      const { provider, allowed_senders } = change;
      if (provider !== undefined) await requireProvider(provider);
      const changed = await store.changeKey(id, {
        ...change,
        allowed_senders: allowed_senders && sendersOf(allowed_senders),
      });
      return found(changed, "key_not_found");
    },
  };
}

function templateAdmin({ store }: AdminDeps) {
  return {
    async saveTemplate(name: string, input: TemplateInput): Promise<Template> {
      checkTemplate(input);
      return store.saveTemplate(name, input);
    },
    async renderTemplate(
      name: string,
      version: number | null,
      values: TemplateValues,
    ): Promise<RenderedTemplate> {
      const template = await store.template(name, version);
      return renderTemplate(found(template, "template_not_found"), values);
    },
    async deleteTemplate(name: string): Promise<void> {
      if (await store.deleteTemplate(name)) return;
      throw new AppError("template_not_found");
    },
  };
}

function suppressionAdmin({ store }: AdminDeps) {
  return {
    async suppression(address: string): Promise<Suppression> {
      const saved = await store.suppression(suppressedAddressOf(address));
      return found(saved, "suppression_not_found");
    },
    addSuppression: async (address: string): Promise<Suppression> =>
      store.addSuppression(suppressedAddressOf(address)),
    async removeSuppression(address: string): Promise<void> {
      const suppressed = suppressedAddressOf(address);
      const isRemoved = await store.removeSuppression(suppressed);
      if (!isRemoved) throw new AppError("suppression_not_found");
    },
  };
}

export function createAdmin(deps: AdminDeps) {
  return {
    ...providerAdmin(deps),
    ...keyAdmin(deps),
    ...templateAdmin(deps),
    ...suppressionAdmin(deps),
  };
}

export type Admin = ReturnType<typeof createAdmin>;
