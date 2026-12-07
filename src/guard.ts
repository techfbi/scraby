import dns from "node:dns";
import net from "node:net";
import ipaddr from "ipaddr.js";

/**
 * Network guard. Stops the crawler from being pointed at private networks,
 * loopback, cloud metadata endpoints (169.254.169.254) and other internal
 * addresses, either directly or through a link or redirect (SSRF).
 */

export class BlockedAddressError extends Error {
  readonly code = "SCRABY_BLOCKED_ADDRESS";
  constructor(message: string) {
    super(message);
    this.name = "BlockedAddressError";
  }
}

/**
 * True when an IP address is anything other than an ordinary public address.
 * Unparseable input counts as blocked.
 */
export const isBlockedAddress = (address: string): boolean => {
  const bare = address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
  // Zone ids like fe80::1%eth0 only appear on local links
  if (bare.includes("%")) return true;
  if (!ipaddr.isValid(bare)) return true;

  let parsed = ipaddr.parse(bare);
  if (parsed.kind() === "ipv6") {
    const v6 = parsed as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) parsed = v6.toIPv4Address();
  }
  // Only plain public unicast is allowed. This rejects private, loopback,
  // link local, carrier NAT, multicast, reserved, documentation, 6to4,
  // Teredo and NAT64 ranges, which can all hide an internal address.
  return parsed.range() !== "unicast";
};

const isLocalhostName = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "localhost" || host.endsWith(".localhost");
};

/**
 * Checks a hostname before any connection is made. IP literals are checked
 * here because Node does not run a DNS lookup for them.
 */
export const assertHostAllowed = (hostname: string, allowPrivateNetwork: boolean): void => {
  if (allowPrivateNetwork) return;
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (isLocalhostName(bare)) throw new BlockedAddressError(`Blocked local host: ${hostname}`);
  if (net.isIP(bare) !== 0 && isBlockedAddress(bare)) {
    throw new BlockedAddressError(`Blocked private or reserved address: ${hostname}`);
  }
};

type LookupAddress = { address: string; family: number };
type LookupAll = (
  hostname: string,
  options: dns.LookupAllOptions,
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * A replacement for dns.lookup used at connect time. Every address the name
 * resolves to is checked, and the connection uses only the checked result,
 * so a DNS answer cannot change between the check and the connect.
 */
export const createGuardedLookup = (allowPrivateNetwork: boolean, resolver: LookupAll = dns.lookup as LookupAll) =>
  (hostname: string, options: dns.LookupOptions | number | undefined, callback: LookupCallback): void => {
    const opts: dns.LookupOptions = typeof options === "number" ? { family: options } : { ...(options ?? {}) };
    const wantAll = opts.all === true;

    resolver(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err, wantAll ? [] : "");
      if (!addresses || addresses.length === 0) {
        const notFound = Object.assign(new Error(`No address for ${hostname}`), { code: "ENOTFOUND" });
        return callback(notFound, wantAll ? [] : "");
      }
      if (!allowPrivateNetwork) {
        // Reject the whole name when any answer is internal, so a mixed
        // answer cannot be used to reach an internal address.
        const bad = addresses.find((a) => isBlockedAddress(a.address));
        if (bad) {
          return callback(
            new BlockedAddressError(`Blocked ${hostname}: resolves to private or reserved address ${bad.address}`),
            wantAll ? [] : "",
          );
        }
      }
      if (wantAll) return callback(null, addresses);
      const first = addresses[0] as LookupAddress;
      return callback(null, first.address, first.family);
    });
  };

/**
 * Resolves a hostname and checks every address. Used before requests that go
 * through a proxy, where the proxy and not this process does the final lookup.
 */
export const assertResolvesPublic = async (
  hostname: string,
  allowPrivateNetwork: boolean,
  resolver: LookupAll = dns.lookup as LookupAll,
): Promise<void> => {
  assertHostAllowed(hostname, allowPrivateNetwork);
  if (allowPrivateNetwork || net.isIP(hostname.replace(/^\[|\]$/g, "")) !== 0) return;
  const lookup = createGuardedLookup(false, resolver);
  await new Promise<void>((resolve, reject) => {
    lookup(hostname, { all: true }, (err) => (err ? reject(err) : resolve()));
  });
};
