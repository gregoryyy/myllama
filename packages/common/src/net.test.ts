import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { hostKind, isLocalName, isPrivateAddress, publicOnly, readCapped } from "./net.ts";

describe("where an address points (M28)", () => {
  it("knows this Mac and the local network in every spelling", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.100.0.1",
      "0.0.0.0",
      "198.18.0.1",
      "192.0.0.8",
      "255.255.255.255",
      "::1",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::7f00:1",
      "64:ff9b::7f00:1",
      "2002:c0a8:0101::1",
      "fd12::1",
      "fe80::1%en0",
      "ff02::1",
    ])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "1.1.1.1", "2606:4700::1111", "::ffff:1.1.1.1", "64:ff9b::101:101", "2002:0101:0101::1"])
      expect(isPrivateAddress(ip), ip).toBe(false);
    expect(isPrivateAddress("not-an-ip")).toBe(true);
  });

  it("calls names local by their ending, and the rest by what they resolve to", async () => {
    for (const h of ["localhost", "printer.local", "nas.lan", "router.home.arpa", "api.internal", "intranet"]) expect(isLocalName(h), h).toBe(true);
    expect(isLocalName("api.example.com")).toBe(false);
    expect(await hostKind("http://[::1]:8080/x")).toBe("local");
    expect(await hostKind("https://api.example.com", async () => ["93.184.216.34"])).toBe("public");
    expect(await hostKind("https://evil.example", async () => ["93.184.216.34", "10.0.0.5"])).toBe("local");
    expect(await hostKind("http://localhost.:11434/")).toBe("local");
  });

  it("refuses to connect to a local address even when a name says otherwise", async () => {
    const server = createServer((_q, r) => r.end("secret")).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as AddressInfo).port;
    try {
      // a name the check can't tell is local, resolving to loopback at connection time
      await expect(fetch(`http://localhost:${port}/`, publicOnly() as RequestInit)).rejects.toThrow();
      expect(await (await fetch(`http://localhost:${port}/`)).text()).toBe("secret");
    } finally {
      server.close();
    }
  });

  it("reads a body up to a limit", async () => {
    const r = await readCapped(new Response("x".repeat(100)), 40);
    expect(r).toMatchObject({ cut: true });
    expect(r.bytes.length).toBe(40);
    expect((await readCapped(new Response("abc"), 40)).cut).toBe(false);
  });
});
