// Request helpers for an extension's routes (and the backend's): body parsing, errors as JSON.
import type { Context } from "hono";
import type { z } from "zod";

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413 | 429 | 500 | 503,
    message: string,
  ) {
    super(message);
  }
}

/** A model call wasn't sent: a budget for its provider or project is used up (429). */
export class BudgetBlocked extends HttpError {
  constructor(reason: string) {
    super(429, `Not sent: ${reason} (Stats → Budgets).`);
    this.name = "BudgetBlocked";
  }
}

/** A model failed or declined without giving any text (503). */
export class ModelFailed extends HttpError {
  constructor(message: string) {
    super(503, message);
    this.name = "ModelFailed";
  }
}

/**
 * The request's JSON body, checked with a zod schema (a missing or broken body is null). A body that
 * doesn't fit throws HttpError 400: with `message` when given, else zod's issues by field.
 */
export async function parse<T>(c: Context, schema: z.ZodType<T>, message?: string): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, message ?? parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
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
