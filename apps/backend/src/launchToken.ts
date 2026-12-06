// The launch token (M26, SEC.md): myllama's own API (/api) answers only a browser that opened myllama
// from its link. The links the server opens or prints carry a one-time code instead (M28). The token is kept in the data folder (readable only by you) until it's rotated; opening
// http://localhost:<port>/?token=… sets a cookie for that browser, so bookmarks keep working. Other
// programs on this computer can't use /api without it; they use the OpenAI-compatible /v1 with a key.
// Nobody has to handle the link: the server opens it in the default browser when it starts, and a
// browser that isn't signed in gets a Sign in button that has the server open it again.
//   POST /api/session         {token}  sign this browser in (sets the cookie)
//   GET  /api/session         whether this browser is signed in
//   POST /api/session/open    {port}   open the link in the default browser (the Sign in button)
//   POST /api/session/rotate  a new token: every other browser has to sign in again
import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";

const YEAR = 365 * 24 * 3600;

/** How long a sign-in link works: opened by the server right away, or printed for someone to copy. */
export const LINK_MINUTES = { opened: 2, printed: 10 } as const;

export class LaunchToken {
  private value: string | null = null;
  private seenAt = 0;
  /** one-time sign-in codes (M28): code → when it expires */
  private codes = new Map<string, number>();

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

  /**
   * The link that signs a browser in (LINK_MINUTES: opened at once by the server, or printed in the log). It carries a one-time code, not the token (M28): the link is
   * passed to `open` on the command line and printed in the log, where others can see it, and a code
   * works once, for a few minutes.
   */
  link(port: number, ttlMs = LINK_MINUTES.opened * 60_000): string {
    const code = randomBytes(24).toString("hex");
    const now = Date.now();
    for (const [c, until] of this.codes) if (until < now) this.codes.delete(c);
    this.codes.set(code, now + ttlMs);
    return `http://localhost:${port}/?token=${code}`;
  }

  /** Use a one-time code (true once, while it is fresh). */
  redeem(code: string | undefined | null): boolean {
    if (!code) return false;
    const until = this.codes.get(code);
    this.codes.delete(code);
    return until !== undefined && until >= Date.now();
  }

  signIn(c: Context): void {
    setCookie(c, this.cookieName, this.get(), { httpOnly: true, sameSite: "Strict", path: "/", maxAge: YEAR });
  }

  /** A note next to the token, touched when a signed-in browser uses myllama (at most once a minute). */
  get seenFile(): string {
    return `${this.file}.seen`;
  }

  seen(): void {
    const now = Date.now();
    if (now - this.seenAt < 60_000) return;
    this.seenAt = now;
    try {
      writeFileSync(this.seenFile, "", { mode: 0o600 });
    } catch {
      // only a hint for openOnStart
    }
  }

  /** Whether a signed-in browser used myllama in the last `ms` (then a restart needn't open a tab). */
  seenWithin(ms: number): boolean {
    try {
      return Date.now() - statSync(this.seenFile).mtimeMs < ms;
    } catch {
      return false;
    }
  }
}

/** Open a link in the default browser (open on macOS, start on Windows, else xdg-open); quiet if none. */
export function openInBrowser(url: string): void {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    const p = spawn(cmd, args, { detached: true, stdio: "ignore" });
    p.on("error", () => {});
    p.unref();
  } catch {
    // no browser to open: the printed link and the Sign in button remain
  }
}

/** /api answers only a browser with the cookie (or a request with the X-Myllama-Token header). */
/** Requests that need no sign-in: signing in, and asking the server to open the sign-in link. */
const OPEN = new Set(["/api/session", "/api/session/open"]);

export function launchTokenGuard(t: LaunchToken, enabled: () => boolean): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path;
    // an MCP server's OAuth provider sends the browser back here without the cookie (it is SameSite);
    // the callback accepts only a state myllama issued (mcpAuth.ts)
    if (!path.startsWith("/api/") || (OPEN.has(path) && c.req.method === "POST") || (path === "/api/mcp/oauth/callback" && c.req.method === "GET"))
      return next();
    if (!enabled()) return (t.seen(), next());
    const cookie = t.matches(getCookie(c, t.cookieName));
    if (cookie || t.matches(c.req.header("x-myllama-token"))) {
      if (cookie) t.seen();
      return next();
    }
    return c.json({ error: "This browser isn't signed in to myllama.", code: "launch_token" }, 401);
  };
}

export interface SessionOptions {
  /** ports the UI is served on; the link opens only on one of these (the first unless the page names another) */
  uiPorts: number[];
  open?: (url: string) => void;
}

export function mountSessionRoutes(app: Hono, t: LaunchToken, enabled: () => boolean, opts: SessionOptions): void {
  const open = opts.open ?? openInBrowser;
  let openedAt = 0;
  app.post("/api/session", async (c) => {
    if (!enabled()) return c.json({ signedIn: true });
    const body = z.object({ token: z.string() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success || !(t.redeem(body.data.token) || t.matches(body.data.token)))
      return c.json({ error: "This sign-in link is old: use the Sign in button.", code: "launch_token" }, 401);
    t.signIn(c);
    return c.json({ signedIn: true });
  });
  // The Sign in button. Whoever asks only makes the default browser open the link: the token goes to
  // that browser, never to the caller, and only to a port myllama's UI is served on.
  app.post("/api/session/open", async (c) => {
    if (!enabled()) return c.json({ opened: false, signedIn: true });
    if (Date.now() - openedAt < 5000) return c.json({ error: "Just opened: look for the new tab." }, 429);
    const body = z.object({ port: z.number().int() }).safeParse(await c.req.json().catch(() => null));
    const port = opts.uiPorts.find((p) => body.success && p === body.data.port) ?? opts.uiPorts[0]!;
    openedAt = Date.now();
    open(t.link(port));
    return c.json({ opened: true });
  });
  app.get("/api/session", (c) => c.json({ signedIn: true, tokenRequired: enabled() }));
  app.post("/api/session/rotate", (c) => {
    t.rotate();
    // this browser stays signed in; the others have to open the new link
    t.signIn(c);
    return c.json({ signedIn: true });
  });
}

export interface OpenOnStart {
  /** the port the browser should open (Vite's in development) */
  uiPort: number;
  /** server.openBrowser, and not MYLLAMA_OPEN_BROWSER=off */
  enabled: boolean;
  tokenOn: boolean;
  env?: NodeJS.ProcessEnv;
  /** the parent process: a watcher that restarts the server keeps its pid (dev), so it opens once */
  parent?: number;
  open?: (url: string) => void;
  /** whether the UI answers yet */
  up?: (url: string) => Promise<boolean>;
}

const answers = async (url: string) => {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
};

/**
 * Open myllama in the default browser when the server starts, signed in. Not over SSH (the browser
 * would be on the other machine), not when a signed-in browser used it in the last 10 minutes (its tab
 * reconnects by itself), and once per watcher in development, where every edit restarts the server.
 */
export async function openOnStart(t: LaunchToken, o: OpenOnStart): Promise<"opened" | "skipped"> {
  const env = o.env ?? process.env;
  if (!o.enabled || env.SSH_CONNECTION || env.SSH_TTY || t.seenWithin(10 * 60_000)) return "skipped";
  const marker = `${t.file}.opened`;
  const parent = String(o.parent ?? process.ppid);
  try {
    if (readFileSync(marker, "utf8").trim() === parent) return "skipped";
  } catch {
    // never opened before
  }
  const base = `http://localhost:${o.uiPort}/`;
  // Vite may still be starting
  const up = o.up ?? answers;
  for (let i = 0; i < 40 && !(await up(base)); i++) await new Promise((r) => setTimeout(r, 500));
  (o.open ?? openInBrowser)(o.tokenOn ? t.link(o.uiPort) : base);
  try {
    writeFileSync(marker, parent, { mode: 0o600 });
  } catch {
    // opens again on the next start
  }
  return "opened";
}
