// The launch token (M26, SEC.md): myllama's own API (/api) answers only a browser that opened myllama
// from its link. The token is kept in the data folder (readable only by you) until it's rotated; opening
// http://localhost:<port>/?token=… sets a cookie for that browser, so bookmarks keep working. Other
// programs on this computer can't use /api without it; they use the OpenAI-compatible /v1 with a key.
//   POST /api/session         {token}  sign this browser in (sets the cookie)
//   GET  /api/session         whether this browser is signed in
//   POST /api/session/rotate  a new token: every other browser has to open the new link
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";

const YEAR = 365 * 24 * 3600;

export class LaunchToken {
  private value: string | null = null;

  constructor(
    readonly file: string,
    /** the server's port: cookies are shared across ports on localhost, so each instance names its own */
    readonly port: number,
  ) {}

  get cookieName(): string {
    return `myllama_${this.port}`;
  }

  /** The token, made on first use. */
  get(): string {
    if (this.value) return this.value;
    if (existsSync(this.file)) {
      const t = readFileSync(this.file, "utf8").trim();
      if (/^[a-f0-9]{48}$/.test(t)) return (this.value = t);
    }
    return this.rotate();
  }

  /** A new token; the old one stops working at once. */
  rotate(): string {
    const t = randomBytes(24).toString("hex");
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, `${t}\n`, { mode: 0o600 });
    chmodSync(this.file, 0o600);
    return (this.value = t);
  }

  matches(candidate: string | undefined | null): boolean {
    if (!candidate) return false;
    // compare hashes, so the comparison takes the same time whatever the length
    const a = createHash("sha256").update(candidate).digest();
    const b = createHash("sha256").update(this.get()).digest();
    return timingSafeEqual(a, b);
  }

  /** The link that signs a browser in. */
  link(port: number): string {
    return `http://localhost:${port}/?token=${this.get()}`;
  }

  signIn(c: Context): void {
    setCookie(c, this.cookieName, this.get(), { httpOnly: true, sameSite: "Strict", path: "/", maxAge: YEAR });
  }
}

/** /api answers only a browser with the cookie (or a request with the X-Myllama-Token header). */
export function launchTokenGuard(t: LaunchToken, enabled: () => boolean): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path;
    if (!enabled() || !path.startsWith("/api/") || (path === "/api/session" && c.req.method === "POST")) return next();
    if (t.matches(getCookie(c, t.cookieName)) || t.matches(c.req.header("x-myllama-token"))) return next();
    return c.json({ error: "Open myllama from its link: `just open`, or the link the server printed when it started.", code: "launch_token" }, 401);
  };
}

export function mountSessionRoutes(app: Hono, t: LaunchToken, enabled: () => boolean): void {
  app.post("/api/session", async (c) => {
    if (!enabled()) return c.json({ signedIn: true });
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
    if (typeof body?.token !== "string" || !t.matches(body.token)) return c.json({ error: "This link is old or wrong: open myllama with the link from `just open`.", code: "launch_token" }, 401);
    t.signIn(c);
    return c.json({ signedIn: true });
  });
  app.get("/api/session", (c) => c.json({ signedIn: true, tokenRequired: enabled() }));
  app.post("/api/session/rotate", (c) => {
    t.rotate();
    // this browser stays signed in; the others have to open the new link
    t.signIn(c);
    return c.json({ signedIn: true });
  });
}
