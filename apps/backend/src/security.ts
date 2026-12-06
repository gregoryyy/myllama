// Reject requests that don't come from myllama's own page. Guards against DNS rebinding (Host check)
// and cross-site requests from other browser tabs (Origin check). ARCH.md §4, SEC.md.
// Cookies on localhost are shared by every port, so the Origin must be one of myllama's own ports
// (M28): a page another program serves on localhost:3000 is a different site's page. /v1 is for other
// apps, with a key of their own (no cookie), so any loopback origin may use it.
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

const MB = 1024 * 1024;
/** Request bodies are read whole: files (multipart) up to 250 MB a request, anything else 25 MB (M28). */
export const LIMITS = { files: 250 * MB, other: 25 * MB };

export const sizeLimit: MiddlewareHandler = (c, next) => {
  const files = (c.req.header("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
  const maxSize = files ? LIMITS.files : LIMITS.other;
  return bodyLimit({ maxSize, onError: (c) => c.json({ error: `The request is too large (more than ${maxSize / MB} MB).` }, 413) })(c, next);
};

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const hostname = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
  return LOOPBACK.has(hostname.toLowerCase());
}

/** A loopback origin, on one of `ports` when given. */
export function isLoopbackOrigin(origin: string, ports?: number[]): boolean {
  try {
    const u = new URL(origin);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !LOOPBACK.has(u.hostname.toLowerCase())) return false;
    const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    return !ports || ports.includes(port);
  } catch {
    return false;
  }
}

/** Paths a browser reaches from another site on purpose: an MCP sign-in coming back (mcpAuth.ts). */
const CROSS_SITE_OK = new Set(["/api/mcp/oauth/callback"]);

export function loopbackOnly(o: { ports: () => number[] }): MiddlewareHandler {
  return async (c, next) => {
    if (!isLoopbackHost(c.req.header("host"))) return c.text("forbidden host", 403);
    const path = c.req.path;
    const origin = c.req.header("origin");
    if (origin && !isLoopbackOrigin(origin, path.startsWith("/v1/") ? undefined : o.ports())) return c.text("forbidden origin", 403);
    // a request another page started (an image, a link, a form on another localhost port): the
    // browser says so even where it sends no Origin
    const site = c.req.header("sec-fetch-site");
    if (path.startsWith("/api/") && (site === "cross-site" || site === "same-site") && !CROSS_SITE_OK.has(path))
      return c.text("forbidden: request from another site", 403);
    await next();
  };
}
