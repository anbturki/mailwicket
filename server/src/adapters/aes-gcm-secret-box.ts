import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { SecretBox } from "../application/content";

const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = "v1";

/** Sealed text is `v1.<base64url of nonce, tag and ciphertext>`; the context is authenticated, not stored. */
export function createAesGcmSecretBox(key: Uint8Array): SecretBox {
  return {
    seal(secret, context) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, nonce, {
        authTagLength: TAG_BYTES,
      });
      cipher.setAAD(Buffer.from(context));
      const sealed = Buffer.concat([cipher.update(secret), cipher.final()]);
      const parts = Buffer.concat([nonce, cipher.getAuthTag(), sealed]);
      return `${VERSION}.${parts.toString("base64url")}`;
    },
    open(text, context) {
      const [version, encoded = ""] = text.split(".");
      const parts = Buffer.from(encoded, "base64url");
      if (version !== VERSION || parts.length < NONCE_BYTES + TAG_BYTES) {
        throw new Error("not a sealed secret");
      }
      const nonce = parts.subarray(0, NONCE_BYTES);
      const tag = parts.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
      const decipher = createDecipheriv(ALGORITHM, key, nonce, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(tag);
      const sealed = parts.subarray(NONCE_BYTES + TAG_BYTES);
      return Buffer.concat([
        decipher.update(sealed),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
