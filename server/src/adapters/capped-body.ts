/** The body, or `null` as soon as it is longer than allowed: the rest is not read. Rejects with the signal's reason when that comes first. */
export async function readCapped(
  source: Request | Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  if (source.body === null) return new Uint8Array();
  const reader = source.body.getReader();
  const stop = () => void reader.cancel().catch(() => {});
  signal?.addEventListener("abort", stop);
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) return Buffer.concat(chunks);
      size += value.byteLength;
      if (size > maxBytes) {
        stop();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
