import { lookup } from "node:dns/promises";
import { connect, isIP, type Socket } from "node:net";
import { SendError } from "../application/mail-sender";
import type { SmtpSettings } from "../application/mail-store";
import { SEND_FAILURE } from "../constants";
import { isPublicAddress, unmapped } from "./public-address";

/** `host:port`, as the owner of the server lists the private ones. */
export function endpointOf({
  host,
  port,
}: Pick<SmtpSettings, "host" | "port">): string {
  const name = isIP(host) === 6 ? `[${host}]` : host;
  return `${name}:${port}`.toLowerCase();
}

/** Every address of the host, once all of them are known to be allowed. */
async function checkedAddressesOf(
  host: string,
  isPrivateAllowed: boolean,
): Promise<readonly string[]> {
  const found =
    isIP(host) === 0
      ? await lookup(host, { all: true, verbatim: true }).catch(() => {
          throw new SendError(SEND_FAILURE.unreachable, false);
        })
      : [{ address: host }];
  const addresses = found.map((entry) => entry.address);
  if (!isPrivateAllowed && !addresses.every(isPublicAddress)) {
    throw new SendError(SEND_FAILURE.addressRefused, false);
  }
  return addresses.map(unmapped);
}

function dial(
  address: string,
  port: number,
  signal: AbortSignal,
): Promise<Socket> {
  const { promise, resolve, reject } = Promise.withResolvers<Socket>();
  const socket = connect({ host: address, port });
  const giveUp = () => {
    signal.removeEventListener("abort", giveUp);
    socket.destroy();
    const failure = signal.aborted
      ? SEND_FAILURE.timeout
      : SEND_FAILURE.unreachable;
    reject(new SendError(failure, false));
  };
  signal.addEventListener("abort", giveUp);
  socket.once("error", giveUp);
  socket.once("connect", () => {
    signal.removeEventListener("abort", giveUp);
    socket.off("error", giveUp);
    resolve(socket);
  });
  return promise;
}

/** Connects to an address that was checked, so a name that answers differently a moment later leads nowhere else. */
export async function openSmtpSocket(
  settings: SmtpSettings,
  privateHosts: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<Socket> {
  const { host, port } = settings;
  const isPrivateAllowed = privateHosts.has(endpointOf(settings));
  let last: unknown = new SendError(SEND_FAILURE.unreachable, false);
  for (const address of await checkedAddressesOf(host, isPrivateAllowed)) {
    if (signal.aborted) throw new SendError(SEND_FAILURE.timeout, false);
    try {
      return await dial(address, port, signal);
    } catch (error) {
      last = error;
    }
  }
  throw last;
}
