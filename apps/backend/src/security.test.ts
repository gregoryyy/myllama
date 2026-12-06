import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { isLoopbackHost, isLoopbackOrigin, LIMITS, loopbackOnly, sizeLimit } from "./security.ts";

function app() {
  const a = new Hono();
  a.use("*", loopbackOnly({ ports: () => [5173, 7331] }));
  a.use("*", sizeLimit);
  a.all("*", async (c) => c.text(c.req.method === "POST" ? `got ${(await c.req.text()).length}` : "ok"));
  return a;
}
const req = (path: string, headers: Record<string, string>, init: RequestInit = {}) =>
  app().request(`http://localhost:7331${path}`, { ...init, headers: { host: "localhost:7331", ...headers } });

describe("requests from myllama's own pages only (M28)", () => {
  it("knows loopback hosts and origins, on myllama's ports", () => {
    for (const h of ["localhost:7331", "127.0.0.1", "[::1]:5173"]) expect(isLoopbackHost(h), h).toBe(true);
    for (const h of ["localhost.evil.com", "evil.com", "", undefined, "192.168.1.2:7331"]) expect(isLoopbackHost(h), String(h)).toBe(false);
    expect(isLoopbackOrigin("http://localhost:5173", [5173, 7331])).toBe(true);
    expect(isLoopbackOrigin("http://127.0.0.1:7331", [5173, 7331])).toBe(true);
    expect(isLoopbackOrigin("http://localhost:3000", [5173, 7331])).toBe(false);
    expect(isLoopbackOrigin("http://localhost", [5173, 7331])).toBe(false);
    expect(isLoopbackOrigin("http://localhost:3000")).toBe(true);
    expect(isLoopbackOrigin("null")).toBe(false);
    expect(isLoopbackOrigin("file://")).toBe(false);
  });

  it("refuses other hosts (DNS rebinding) and pages on other ports or sites", async () => {
    expect((await req("/api/info", {})).status).toBe(200);
    expect((await req("/api/info", { host: "evil.example:7331" })).status).toBe(403);
    expect((await req("/api/info", { origin: "http://localhost:5173" })).status).toBe(200);
    // another program's page on localhost shares the cookie, not the right to use it
    expect((await req("/api/mcp/servers", { origin: "http://localhost:3000" }, { method: "POST", body: "{}" })).status).toBe(403);
    expect((await req("/api/info", { origin: "null" })).status).toBe(403);
    expect((await req("/api/info", { origin: "https://evil.example" })).status).toBe(403);
    // an image or link on another page: no Origin, but the browser says where it came from
    expect((await req("/api/files/x", { "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await req("/api/files/x", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await req("/api/files/x", { "sec-fetch-site": "same-origin" })).status).toBe(200);
    // the page itself may be opened from anywhere (a link in another app), and an MCP sign-in comes back
    expect((await req("/", { "sec-fetch-site": "cross-site" })).status).toBe(200);
    expect((await req("/api/mcp/oauth/callback?state=x", { "sec-fetch-site": "cross-site" })).status).toBe(200);
    // other apps use /v1 with their own key, from any loopback origin
    expect((await req("/v1/models", { origin: "http://localhost:3000" })).status).toBe(200);
  });

  it("refuses bodies over the limits", async () => {
    expect(await (await req("/api/x", { "content-type": "application/json" }, { method: "POST", body: "x".repeat(1000) })).text()).toBe("got 1000");
    const big = await req("/api/x", { "content-type": "application/json", "content-length": String(LIMITS.other + 1) }, { method: "POST", body: "x" });
    expect(big.status).toBe(413);
    const file = await req(
      "/api/uploads",
      { "content-type": "multipart/form-data; boundary=x", "content-length": String(LIMITS.other + 1) },
      { method: "POST", body: "x" },
    );
    expect(file.status).not.toBe(413);
  });
});
