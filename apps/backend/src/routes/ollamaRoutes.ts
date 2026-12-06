// Ollama model management endpoints (ARCH.md §4: /api/ollama/*). `?provider=` picks another
// Ollama-type provider (default: the built-in "ollama").
import type { Context, Hono } from "hono";
import { z } from "zod";
import { broadcast } from "@myllama/kernel/events";
import { OllamaAdmin } from "../ollamaAdmin.ts";
import type { Providers } from "../providers.ts";
import { hfRepo } from "../huggingface.ts";

const NAME = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w.\-/:]+$/, "model names use letters, digits, . - _ / :");

export function mountOllamaRoutes(app: Hono, providers: Providers): void {
  const admins = new Map<string, OllamaAdmin>();
  const admin = (c: Context): OllamaAdmin => {
    const id = c.req.query("provider") || "ollama";
    let a = admins.get(id);
    if (!a) {
      a = new OllamaAdmin(
        () => providers.config.providers.find((p) => p.id === id && p.type === "ollama" && p.enabled)?.baseUrl ?? null,
        () => {
          providers.forgetStatus(id);
          broadcast({ type: "models_changed" });
        },
      );
      admins.set(id, a);
    }
    return a;
  };
  const run = (fn: (c: Context) => Promise<unknown>) => async (c: Context) => {
    try {
      const r = await fn(c);
      return r instanceof Response ? r : c.json(r ?? { ok: true });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  };
  const body = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    return parsed.data;
  };

  app.get(
    "/api/ollama/models",
    run((c) => admin(c).installed()),
  );
  app.get(
    "/api/ollama/ps",
    run((c) => admin(c).running()),
  );
  app.get(
    "/api/ollama/show",
    run(async (c) => admin(c).show(NAME.parse(c.req.query("name")))),
  );
  app.get(
    "/api/ollama/pulls",
    run(async (c) => admin(c).pulls()),
  );
  // a Hugging Face repository's GGUF quantizations (M25), to pull as hf.co/<repo>:<quant>
  app.get(
    "/api/ollama/hf",
    run(async (c) => hfRepo(c.req.query("repo") ?? "")),
  );
  app.post(
    "/api/ollama/pull",
    run(async (c) => admin(c).pull((await body(c, z.object({ name: NAME }))).name)),
  );
  app.delete(
    "/api/ollama/pulls/:id",
    run(async (c) => ({ ok: admin(c).cancel(c.req.param("id")!) })),
  );
  app.delete(
    "/api/ollama/models/:name{.+}",
    run(async (c) => admin(c).remove(NAME.parse(decodeURIComponent(c.req.param("name")!)))),
  );
  app.post(
    "/api/ollama/copy",
    run(async (c) => {
      const b = await body(c, z.object({ source: NAME, destination: NAME, rename: z.boolean().optional() }));
      return b.rename ? admin(c).rename(b.source, b.destination) : admin(c).copy(b.source, b.destination);
    }),
  );
  app.post(
    "/api/ollama/create",
    run(async (c) => {
      const b = await body(c, z.object({ name: NAME, modelfile: z.string().min(1).max(200_000) }));
      return admin(c).create(b.name, b.modelfile);
    }),
  );
  app.post(
    "/api/ollama/load",
    run(async (c) => {
      const b = await body(c, z.object({ name: NAME }));
      return admin(c).load(b.name, providers.override(`${c.req.query("provider") || "ollama"}:${b.name}`)?.keepAlive);
    }),
  );
  app.post(
    "/api/ollama/unload",
    run(async (c) => admin(c).unload((await body(c, z.object({ name: NAME }))).name)),
  );
}
