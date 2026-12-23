import type { CallerKey, MailStore } from "../application/mail-store";
import { SENDING_KEY_PREFIX } from "../constants";
import { AppError } from "../errors";

export interface CallersDeps {
  readonly store: Pick<MailStore, "callerOf">;
  readonly hashOf: (key: string) => Uint8Array;
  readonly isAdminKey: (hash: Uint8Array) => boolean;
}

const BEARER = /^Bearer +(\S{1,512})$/i;

export function createCallers({ store, hashOf, isAdminKey }: CallersDeps) {
  function tokenOf(request: Request): string {
    const token = BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
    if (token === undefined) throw new AppError("invalid_api_key");
    return token;
  }

  async function keyOf(token: string): Promise<CallerKey> {
    const key = token.startsWith(SENDING_KEY_PREFIX)
      ? await store.callerOf(hashOf(token))
      : null;
    if (key === null) throw new AppError("invalid_api_key");
    return key;
  }

  return {
    async key(request: Request): Promise<CallerKey> {
      const token = tokenOf(request);
      if (isAdminKey(hashOf(token))) throw new AppError("sending_key_required");
      return keyOf(token);
    },
    async admin(request: Request): Promise<void> {
      const token = tokenOf(request);
      if (isAdminKey(hashOf(token))) return;
      await keyOf(token);
      throw new AppError("admin_key_required");
    },
  };
}

export type Callers = ReturnType<typeof createCallers>;
