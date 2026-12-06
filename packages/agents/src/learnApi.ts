// API integrations learned once (ROAD.md M46). The model reads a service's documentation and writes
// the calls a task needs as a short draft (base URL, auth, operations with their parameters); this
// module checks the draft and turns it into a small OpenAPI 3 spec, so the API tools runtime (apis.ts)
// runs it like an API added by hand: no code is written or run, only HTTP requests.
import { z } from "zod";

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const OP_ID = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const Param = z.object({
  name: z.string().min(1).max(100),
  in: z.enum(["path", "query", "header"]).default("query"),
  required: z.boolean().optional(),
  type: z.enum(["string", "number", "integer", "boolean", "array"]).default("string"),
  description: z.string().max(500).optional(),
  /** a value that works, for the tool's description */
  example: z.unknown().optional(),
});

const Operation = z.object({
  id: z.string().regex(OP_ID, "an operation id is a word: letters, digits and _ (getForecast)"),
  method: z
    .string()
    .transform((m) => m.toLowerCase())
    .pipe(z.enum(["get", "post", "put", "patch", "delete", "head"])),
  path: z
    .string()
    .min(1)
    .max(500)
    .refine((p) => p.startsWith("/"), "a path starts with / (relative to the base URL)"),
  summary: z.string().max(600).default(""),
  params: z.array(Param).max(40).default([]),
  /** a JSON body: what it is, and an example of one */
  body: z.object({ description: z.string().max(1000).optional(), example: z.unknown().optional(), required: z.boolean().optional() }).optional(),
});

export const ApiDraft = z.object({
  name: z.string().regex(NAME, "the name is short and lower-case: letters, digits, - and _ (open-meteo)"),
  title: z.string().min(1).max(100),
  baseUrl: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "the base URL is http(s)"),
  /** the pages it was learned from */
  docs: z.array(z.string().url()).max(10).default([]),
  auth: z
    .object({
      type: z.enum(["none", "bearer", "header", "query"]).default("none"),
      /** the header or query parameter that carries the key */
      name: z.string().max(100).optional(),
      /** where the user makes a key */
      keyUrl: z.string().url().optional(),
    })
    .default({ type: "none" }),
  operations: z.array(Operation).min(1).max(30),
});
export type ApiDraft = z.infer<typeof ApiDraft>;

/** The draft's problems in a form the model can fix, or the draft. */
export function readDraft(raw: unknown): { draft: ApiDraft } | { problems: string } {
  const r = ApiDraft.safeParse(raw);
  if (r.success) {
    const ids = r.data.operations.map((o) => o.id);
    const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (twice.length) return { problems: `operations: the id ${twice[0]} is used twice` };
    for (const o of r.data.operations) {
      const inPath = [...o.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
      const missing = inPath.filter((p) => !o.params.some((x) => x.name === p && x.in === "path"));
      if (missing.length) return { problems: `operations.${o.id}: the path has {${missing[0]}}, so it needs a parameter of that name with in: path` };
    }
    return { draft: r.data };
  }
  return { problems: r.error.issues.map((i) => `${i.path.join(".") || "the draft"}: ${i.message}`).join("; ") };
}

type Json = Record<string, unknown>;

const schemaOf = (p: z.infer<typeof Param>): Json =>
  p.type === "array" ? { type: "array", items: { type: "string" } } : { type: p.type, ...(p.example !== undefined ? { example: p.example } : {}) };

/** The OpenAPI 3 spec for a draft (what apis.ts loads). */
export function draftToSpec(d: ApiDraft, meta: { version: number; learnedAt: string }): Json {
  const paths: Record<string, Json> = {};
  for (const o of d.operations) {
    const item = (paths[o.path] ??= {});
    const parameters = o.params.map((p) => ({
      name: p.name,
      in: p.in,
      required: p.in === "path" || p.required === true,
      schema: schemaOf(p),
      ...(p.description ? { description: p.description } : {}),
    }));
    const op: Json = { operationId: o.id, summary: o.summary, ...(parameters.length ? { parameters } : {}) };
    if (o.body) {
      const example = o.body.example;
      op.requestBody = {
        required: o.body.required !== false,
        content: {
          "application/json": {
            schema: { type: "object", ...(o.body.description ? { description: o.body.description } : {}), ...(example !== undefined ? { example } : {}) },
          },
        },
      };
    }
    item[o.method] = op;
  }
  return {
    openapi: "3.0.3",
    info: {
      title: d.title,
      version: String(meta.version),
      description: `Learned by myllama on ${meta.learnedAt.slice(0, 10)} from ${d.docs.join(", ") || "the service's documentation"}.`,
    },
    servers: [{ url: d.baseUrl }],
    paths,
  };
}

/** Whether a failed call looks like the API changed (the operation is gone or moved), not like a bad argument. */
export const looksChanged = (status: number) => status === 404 || status === 405 || status === 410 || status === 501;

/** The words that name a learned API in a message: its name and its title, matched as whole words. */
export function names(text: string, api: { name: string; title: string }): boolean {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const words = [api.name, api.title, api.name.replace(/[-_]+/g, " ")].filter((w) => w.trim().length >= 3);
  return words.some((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(w)}($|[^\\p{L}\\p{N}])`, "iu").test(text));
}
