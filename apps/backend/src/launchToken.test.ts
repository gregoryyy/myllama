import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { LaunchToken, launchTokenGuard, mountSessionRoutes, openOnStart } from "./launchToken.ts";

function setup(enabled = true) {
  const file = join(mkdtempSync(join(tmpdir(), "myllama-token-")), "data", "launch-token");
  const t = new LaunchToken(file, 7331);
  const app = new Hono();
  const opened: string[] = [];
  app.use(
    "*",
    launchTokenGuard(t, () => enabled),
  );
  mountSessionRoutes(app, t, () => enabled, { uiPorts: [5173, 7331], open: (url) => opened.push(url) });
  app.get("/api/info", (c) => c.json({ ok: true }));
  app.get("/index.html", (c) => c.text("page"));
  app.get("/v1/models", (c) => c.json({ data: [] }));
  return { t, app, file, opened };
}

describe("launch token (M26)", () => {
  it("keeps one token in a file only you can read, until it's rotated", () => {
    const { t, file } = setup();
    const a = t.get();
    expect(a).toMatch(/^[a-f0-9]{48}$/);
    expect(readFileSync(file, "utf8").trim()).toBe(a);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(new LaunchToken(file, 7331).get()).toBe(a);
    const b = t.rotate();
    expect(b).not.toBe(a);
    expect(t.matches(a)).toBe(false);
    expect(t.matches(b)).toBe(true);
  });

  it("signs in from links with a one-time code, never the token itself (M28)", async () => {
    const { t, app } = setup();
    const link = t.link(5173);
    expect(link).toMatch(/^http:\/\/localhost:5173\/\?token=[a-f0-9]{48}$/);
    expect(link).not.toContain(t.get());
    const code = new URL(link).searchParams.get("token")!;
    const signIn = (token: string) =>
      app.request("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
    const ok = await signIn(code);
    expect(ok.status).toBe(200);
    // the cookie holds the token, not the code
    expect(ok.headers.get("set-cookie")).toContain(`myllama_7331=${t.get()};`);
    // once only
    expect((await signIn(code)).status).toBe(401);
    // and not when it's stale
    const old = new URL(t.link(5173, -1)).searchParams.get("token")!;
    expect((await signIn(old)).status).toBe(401);
  });

  it("lets /api answer only a signed-in browser; the page, /v1 and signing in stay open", async () => {
    const { t, app } = setup();
    const res = await app.request("/api/info");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "launch_token" });
    expect((await app.request("/index.html")).status).toBe(200);
    expect((await app.request("/v1/models")).status).toBe(200);
    // a wrong token doesn't sign in
    const bad = await app.request("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "nope" }) });
    expect(bad.status).toBe(401);
    // the right one sets a cookie for this server's port
    const ok = await app.request("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: t.get() }) });
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^myllama_7331=[a-f0-9]{48};/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const pair = cookie.split(";")[0]!;
    expect((await app.request("/api/info", { headers: { cookie: pair } })).status).toBe(200);
    expect((await app.request("/api/info", { headers: { "x-myllama-token": t.get() } })).status).toBe(200);
    // renewing signs every other browser out; the one that renewed gets the new cookie
    const rotated = await app.request("/api/session/rotate", { method: "POST", headers: { cookie: pair } });
    expect(rotated.headers.get("set-cookie")).not.toContain(pair);
    expect((await app.request("/api/info", { headers: { cookie: pair } })).status).toBe(401);
  });

  it("Sign in opens the link in the default browser, only on a UI port, never in the answer", async () => {
    const { t, app, opened } = setup();
    const ask = (port: number) =>
      app.request("/api/session/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ port }) });
    const res = await ask(7331);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(t.get());
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^http:\/\/localhost:7331\/\?token=[a-f0-9]{48}$/);
    expect(opened[0]).not.toContain(t.get());
    // at most once every few seconds
    expect((await ask(7331)).status).toBe(429);
  });

  it("never opens the link on a port the UI isn't served on", async () => {
    const { app, opened } = setup();
    await app.request("/api/session/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ port: 9999 }) });
    expect(opened[0]).toMatch(/^http:\/\/localhost:5173\/\?token=/);
  });

  it("notes when a signed-in browser uses myllama", async () => {
    const { t, app } = setup();
    expect(t.seenWithin(60_000)).toBe(false);
    await app.request("/api/info", { headers: { "x-myllama-token": t.get() } });
    expect(t.seenWithin(60_000)).toBe(false);
    await app.request("/api/info", { headers: { cookie: `${t.cookieName}=${t.get()}` } });
    expect(t.seenWithin(60_000)).toBe(true);
  });

  it("does nothing when it's turned off", async () => {
    const { app } = setup(false);
    expect((await app.request("/api/info")).status).toBe(200);
    expect(await (await app.request("/api/session")).json()).toEqual({ signedIn: true, tokenRequired: false });
  });
});

describe("opening myllama when the server starts", () => {
  const start = (t: LaunchToken, o: Partial<Parameters<typeof openOnStart>[1]> = {}) => {
    const opened: string[] = [];
    const run = openOnStart(t, { uiPort: 5173, tokenOn: true, enabled: true, env: {}, parent: 100, open: (u) => opened.push(u), up: async () => true, ...o });
    return run.then((r) => ({ r, opened }));
  };
  const token = () => new LaunchToken(join(mkdtempSync(join(tmpdir(), "myllama-start-")), "launch-token"), 7331);

  it("opens the signed-in link once per watcher, and the plain address without a token", async () => {
    const t = token();
    const first = await start(t);
    expect(first.r).toBe("opened");
    expect(first.opened[0]).toMatch(/^http:\/\/localhost:5173\/\?token=[a-f0-9]{48}$/);
    // the dev watcher restarted the server: same parent
    expect((await start(t)).r).toBe("skipped");
    expect((await start(t, { parent: 101, tokenOn: false })).opened).toEqual(["http://localhost:5173/"]);
  });

  it("stays quiet when turned off, over SSH, or while a signed-in tab is in use", async () => {
    const t = token();
    expect((await start(t, { enabled: false })).r).toBe("skipped");
    expect((await start(t, { env: { SSH_CONNECTION: "1.2.3.4 5 6.7.8.9 22" } })).r).toBe("skipped");
    t.seen();
    expect((await start(t)).r).toBe("skipped");
    // a tab last used an hour ago doesn't count
    const old = new Date(Date.now() - 3600_000);
    utimesSync(t.seenFile, old, old);
    expect((await start(t)).r).toBe("opened");
    expect(existsSync(`${t.file}.opened`)).toBe(true);
  });
});
