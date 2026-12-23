import { PROVIDER_KIND } from "../constants";
import type { SecretBox } from "./content";
import type { ProviderSettings, StoredProvider } from "./mail-store";

/** Where a secret is sent, and as whom. */
function destinationOf(settings: ProviderSettings) {
  if (settings.kind === PROVIDER_KIND.ses) {
    return [settings.kind, settings.region, settings.access_key_id];
  }
  const { kind, host, port, security, username } = settings;
  return [kind, host, port, security, username];
}

export const isSameDestination = (a: ProviderSettings, b: ProviderSettings) =>
  JSON.stringify(destinationOf(a)) === JSON.stringify(destinationOf(b));

/** A sealed secret opens only with the settings it was given for, so whoever can change a row cannot have it sent to a host of theirs. */
export function createProviderSecrets(box: SecretBox) {
  const contextOf = (name: string, settings: ProviderSettings) =>
    `provider:${JSON.stringify([name, ...destinationOf(settings)])}`;
  return {
    seal: (name: string, settings: ProviderSettings, secret: string) =>
      box.seal(secret, contextOf(name, settings)),
    /** Empty for a provider that has none. */
    open: ({ name, settings, sealed_secret }: StoredProvider) =>
      box.open(sealed_secret, contextOf(name, settings)),
  };
}

export type ProviderSecrets = ReturnType<typeof createProviderSecrets>;
