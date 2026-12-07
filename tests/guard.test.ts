import { describe, expect, it } from "vitest";
import {
  assertHostAllowed,
  assertResolvesPublic,
  BlockedAddressError,
  createGuardedLookup,
  isBlockedAddress,
} from "../src/guard.js";
import { normalizeUrl } from "../src/url.js";

// A fake resolver so tests never touch real DNS
const fakeResolver =
  (table: Record<string, string[]>) =>
  (hostname: string, _opts: unknown, cb: (err: NodeJS.ErrnoException | null, a: { address: string; family: number }[]) => void) => {
    const list = table[hostname];
    if (!list) return cb(Object.assign(new Error("not found"), { code: "ENOTFOUND" }), []);
    cb(
      null,
      list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    );
  };

describe("isBlockedAddress", () => {
  it("blocks internal IPv4 ranges", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.3.4",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "255.255.255.255",
      "224.0.0.1",
      "192.0.2.10",
    ]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });

  it("blocks internal IPv6 ranges and tricks", () => {
    for (const ip of [
      "::1",
      "::",
      "fe80::1",
      "fe80::1%eth0",
      "fc00::1",
      "fd12:3456::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "[::1]",
      "64:ff9b::a00:1",
      "2002:7f00:1::",
      "ff02::1",
      "2001:db8::1",
    ]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });

  it("allows public addresses", () => {
    for (const ip of ["93.184.216.34", "1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });

  it("blocks garbage", () => {
    expect(isBlockedAddress("not-an-ip")).toBe(true);
    expect(isBlockedAddress("")).toBe(true);
  });
});

describe("assertHostAllowed", () => {
  it("blocks localhost names and private literals", () => {
    for (const host of ["localhost", "LOCALHOST.", "api.localhost", "127.0.0.1", "[::1]", "169.254.169.254"]) {
      expect(() => assertHostAllowed(host, false), host).toThrow(BlockedAddressError);
    }
  });

  it("catches encoded IP forms after URL parsing", () => {
    // The URL parser turns these into 127.0.0.1, which the guard then blocks
    for (const raw of ["http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/", "http://127.1/"]) {
      const host = new URL(normalizeUrl(raw) as string).hostname;
      expect(() => assertHostAllowed(host, false), raw).toThrow(BlockedAddressError);
    }
  });

  it("allows everything when private networks are allowed", () => {
    expect(() => assertHostAllowed("localhost", true)).not.toThrow();
    expect(() => assertHostAllowed("127.0.0.1", true)).not.toThrow();
  });

  it("allows ordinary names (they are checked again at lookup)", () => {
    expect(() => assertHostAllowed("example.com", false)).not.toThrow();
  });
});

describe("createGuardedLookup", () => {
  const resolver = fakeResolver({
    "public.test": ["93.184.216.34"],
    "internal.test": ["10.0.0.7"],
    "mixed.test": ["93.184.216.34", "127.0.0.1"],
    "metadata.test": ["169.254.169.254"],
  });

  const run = (host: string, opts: object, allowPrivate = false) =>
    new Promise<{ err: Error | null; address: unknown; family?: number }>((resolve) => {
      createGuardedLookup(allowPrivate, resolver)(host, opts, (err, address, family) =>
        resolve({ err, address, family }),
      );
    });

  it("passes public answers through in both result shapes", async () => {
    expect(await run("public.test", {})).toMatchObject({ err: null, address: "93.184.216.34", family: 4 });
    const all = await run("public.test", { all: true });
    expect(all.err).toBeNull();
    expect(all.address).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  it("refuses names that resolve to internal addresses", async () => {
    for (const host of ["internal.test", "mixed.test", "metadata.test"]) {
      const res = await run(host, {});
      expect(res.err, host).toBeInstanceOf(BlockedAddressError);
    }
  });

  it("allows internal answers only when asked", async () => {
    expect((await run("internal.test", {}, true)).err).toBeNull();
  });

  it("passes DNS errors through", async () => {
    expect((await run("missing.test", {})).err).toMatchObject({ code: "ENOTFOUND" });
  });
});

describe("assertResolvesPublic", () => {
  const resolver = fakeResolver({ "public.test": ["1.1.1.1"], "internal.test": ["192.168.0.2"] });

  it("checks names that a proxy will resolve", async () => {
    await expect(assertResolvesPublic("public.test", false, resolver)).resolves.toBeUndefined();
    await expect(assertResolvesPublic("internal.test", false, resolver)).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(assertResolvesPublic("127.0.0.1", false, resolver)).rejects.toBeInstanceOf(BlockedAddressError);
  });
});
