// Reject requests that don't come from a loopback page. Guards against DNS rebinding (Host check)
// and cross-site requests from other browser tabs (Origin check). DESIGN.md §9.
import type { MiddlewareHandler } from "hono";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const hostname = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
  return LOOPBACK.has(hostname.toLowerCase());
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export const loopbackOnly: MiddlewareHandler = async (c, next) => {
  if (!isLoopbackHost(c.req.header("host"))) return c.text("forbidden host", 403);
  const origin = c.req.header("origin");
  if (origin && !isLoopbackOrigin(origin)) return c.text("forbidden origin", 403);
  await next();
};
