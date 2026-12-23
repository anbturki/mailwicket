import { AppError } from "../errors";
import { readCapped } from "./capped-body";
import type { Fetch } from "./ses-mail-sender";

const MAX_CERTIFICATE_BYTES = 16 * 1_024;
/** Amazon changes its certificate rarely, so a few cover every one in use. */
const MAX_KEPT = 8;
const MAX_FETCHES = 4;
const TIMEOUT_MS = 10_000;

/** Certificates by address, each fetched once. A few fetches run at a time, so made-up addresses cannot turn this server against another. */
export function createCertificateSource(fetch: Fetch) {
  const kept = new Map<string, string>();
  const running = new Map<string, Promise<string>>();

  async function fetched(url: URL): Promise<string> {
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const bytes = response.ok
      ? await readCapped(response, MAX_CERTIFICATE_BYTES)
      : null;
    if (bytes === null) throw new Error("no certificate there");
    return new TextDecoder().decode(bytes);
  }

  return {
    async certificateAt(url: URL): Promise<string> {
      const known = kept.get(url.href) ?? running.get(url.href);
      if (known !== undefined) return known;
      if (running.size >= MAX_FETCHES) throw new AppError("unavailable");
      const work = fetched(url).finally(() => running.delete(url.href));
      running.set(url.href, work);
      return work;
    },
    /** Kept only once it has verified a message. */
    keep(url: URL, certificate: string): void {
      if (kept.size >= MAX_KEPT && !kept.has(url.href)) kept.clear();
      kept.set(url.href, certificate);
    },
  };
}

export type CertificateSource = ReturnType<typeof createCertificateSource>;
