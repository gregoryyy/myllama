// Request helpers for an extension's routes (and the backend's): body parsing, errors as JSON.
import type { Context } from "hono";
import type { z } from "zod";

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413 | 500 | 503,
    message: string,
  ) {
    super(message);
  }
}

export async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

/** A handler whose HttpErrors become JSON error responses. */
export function withErrors<Ctx>(fn: (c: Context, ctx: Ctx) => Promise<Response>) {
  return async (c: Context, ctx: Ctx): Promise<Response> => {
    try {
      return await fn(c, ctx);
    } catch (err) {
      if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  };
}
