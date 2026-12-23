import { AppError } from "../errors";

const RETRY_AFTER_SECONDS = 1;

/** Refuses a key's request while its others already hold too many bytes: a body that waits is held in memory too, so waiting would not help. */
export function createBytesInProgress(perKey: number) {
  const held = new Map<string, number>();

  return function hold(key: string) {
    let own = 0;
    const change = (bytes: number) => {
      own += bytes;
      const all = (held.get(key) ?? 0) + bytes;
      if (all > 0) held.set(key, all);
      else held.delete(key);
    };
    return {
      add(bytes: number): void {
        const others = (held.get(key) ?? 0) - own;
        if (others > 0 && others + own + bytes > perKey) {
          throw new AppError("too_many_requests", {
            retryAfterSeconds: RETRY_AFTER_SECONDS,
          });
        }
        change(bytes);
      },
      release: () => change(-own),
    };
  };
}
