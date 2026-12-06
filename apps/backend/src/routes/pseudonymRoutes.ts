// Pseudonymization API (Settings → Privacy, the chat header): the names list, importing a list, and
// names a LOCAL model finds in a chat, a file or pasted text, for you to confirm. Text to analyze never
// goes to a non-local model: that is what it is being protected from.
import type { Hono } from "hono";
import {
  activePath,
  nodeText,
  parseModelRef,
  type ChatEvent,
  type MaskPatterns,
  type ModelInfo,
  type NameDetectionStatus,
  type PseudonymKind,
  type PseudonymSuggestion,
} from "@myllama/core";
import type { Store } from "@myllama/store/db";
import type { Providers } from "../providers.ts";
import { findNamesPrompt, parseFoundNames } from "@myllama/privacy/nameFinder";
import { parseNameList, type Pseudonyms } from "@myllama/privacy/pseudonyms";
import type { Uploads } from "@myllama/retrieval/uploads";
import { z } from "zod";
import { parse } from "@myllama/extension-api/http";

const Kind = z.enum(["person", "org", "place", "other"]) satisfies z.ZodType<PseudonymKind>;
const NameEntry = z.object({ name: z.string().min(1).max(200), aliases: z.array(z.string().max(200)).max(50).optional(), kind: Kind.optional() });
const Patterns = z.object({
  email: z.boolean().optional(),
  phone: z.boolean().optional(),
  iban: z.boolean().optional(),
  card: z.boolean().optional(),
  ip: z.boolean().optional(),
  address: z.boolean().optional(),
  birthdate: z.boolean().optional(),
  custom: z.array(z.object({ label: z.string().max(100), regex: z.string().max(1000) })).optional(),
});
const CHUNK = 8000;

export { findNamesPrompt, parseFoundNames };

export function mountPseudonymRoutes(
  app: Hono,
  deps: {
    pseudonyms: Pseudonyms;
    store: Store;
    providers: Providers;
    uploads: Uploads;
    defaultModel: () => string | null;
    detection: () => Promise<NameDetectionStatus>;
  },
) {
  const { pseudonyms } = deps;
  const view = () => ({
    file: pseudonyms.file,
    error: pseudonyms.error,
    names: pseudonyms.list(),
    patterns: pseudonyms.patterns(),
    patternErrors: pseudonyms.patternErrors(),
  });

  app.get("/api/pseudonyms", (c) => c.json(view()));

  app.post("/api/pseudonyms", async (c) => {
    const body = await parse(c, z.object({ names: z.array(NameEntry).max(2000) }), "no names given");
    const names = body.names.map((n) => ({ name: n.name, aliases: n.aliases ?? [], kind: n.kind }));
    if (!names.length) return c.json({ error: "no names given" }, 400);
    pseudonyms.add(names);
    return c.json(view());
  });

  app.put("/api/pseudonyms/patterns", async (c) => {
    const b: Partial<MaskPatterns> = await parse(c, Patterns);
    const cur = pseudonyms.patterns();
    const flag = (k: keyof Omit<MaskPatterns, "custom">) => (typeof b[k] === "boolean" ? (b[k] as boolean) : cur[k]);
    const custom = Array.isArray(b.custom)
      ? b.custom.filter((x) => typeof x?.label === "string" && typeof x.regex === "string" && x.label.trim() && x.regex.trim()).slice(0, 50)
      : cur.custom;
    pseudonyms.setPatterns({
      email: flag("email"),
      phone: flag("phone"),
      iban: flag("iban"),
      card: flag("card"),
      ip: flag("ip"),
      address: flag("address"),
      birthdate: flag("birthdate"),
      custom,
    });
    return c.json(view());
  });

  /** What a text looks like when sent, with the current names and patterns. */
  app.post("/api/pseudonyms/preview", async (c) => {
    const b = await parse(c, z.object({ text: z.string() }).nullable());
    return c.json({ text: pseudonyms.preview((b?.text ?? "").slice(0, 20_000)) });
  });

  app.post("/api/pseudonyms/import", async (c) => {
    const body = await parse(c, z.object({ text: z.string().max(1_000_000) }).nullable());
    const names = parseNameList(body?.text ?? "");
    if (!names.length) return c.json({ error: 'no names found: one per line, e.g. "Anna Schmidt; Anna, Frau Schmidt"' }, 400);
    pseudonyms.add(names);
    return c.json({ ...view(), imported: names.length });
  });

  app.patch("/api/pseudonyms", async (c) => {
    const body = await parse(
      c,
      z.object({
        name: z.string().min(1),
        patch: z.object({ name: z.string().min(1).optional(), aliases: z.array(z.string()).optional(), kind: Kind.optional() }),
      }),
      "name and patch are needed",
    );
    try {
      pseudonyms.update(body.name, body.patch);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
    return c.json(view());
  });

  app.delete("/api/pseudonyms", (c) => {
    const name = c.req.query("name");
    if (!name) return c.json({ error: "name is needed" }, 400);
    pseudonyms.remove(name);
    return c.json(view());
  });

  // ----- names found by detection (ROAD.md §2 M13)
  //   GET    /api/pseudonyms/found?conversationId=&unreviewed=1
  //   PATCH  /api/pseudonyms/found       {name, status: auto | ignored}
  //   POST   /api/pseudonyms/found/review {conversationId}   the chat's notice is dismissed
  //   POST   /api/pseudonyms/found/list   {name, aliases?}   moved to the list, keeping its placeholder
  //   DELETE /api/pseudonyms/found?name=  forgotten (may be found again)
  //   GET    /api/pseudonyms/detection    the engine in use
  app.get("/api/pseudonyms/found", (c) => {
    const conv = c.req.query("conversationId");
    const unreviewed = c.req.query("unreviewed") === "1";
    return c.json(pseudonyms.foundNames().filter((f) => (!conv || f.conversationId === conv) && (!unreviewed || !f.reviewed)));
  });
  app.patch("/api/pseudonyms/found", async (c) => {
    const b = await parse(c, z.object({ name: z.string(), status: z.enum(["auto", "ignored"]) }), "name and status (auto or ignored) are needed");
    pseudonyms.setFoundStatus(b.name, b.status);
    return c.json(pseudonyms.foundNames());
  });
  app.post("/api/pseudonyms/found/review", async (c) => {
    const b = await parse(c, z.object({ conversationId: z.string() }), "conversationId is needed");
    pseudonyms.reviewFound(b.conversationId);
    return c.json({ ok: true });
  });
  app.post("/api/pseudonyms/found/list", async (c) => {
    const b = await parse(c, z.object({ name: z.string(), aliases: z.array(z.string()).optional() }), "name is needed");
    try {
      pseudonyms.promoteFound(b.name, b.aliases ?? []);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
    return c.json(view());
  });
  app.delete("/api/pseudonyms/found", (c) => {
    const name = c.req.query("name");
    if (!name) return c.json({ error: "name is needed" }, 400);
    pseudonyms.removeFound(name);
    return c.json(pseudonyms.foundNames());
  });
  app.get("/api/pseudonyms/detection", async (c) => c.json(await deps.detection()));

  /** Names a local model finds in a chat, an uploaded file or pasted text. */
  app.post("/api/pseudonyms/suggest", async (c) => {
    const body = await parse(
      c,
      z
        .object({
          conversationId: z.string().optional(),
          sha: z.string().optional(),
          text: z.string().max(1_000_000).optional(),
          modelRef: z.string().optional(),
        })
        .nullable(),
    );
    let text = body?.text ?? "";
    if (body?.conversationId) {
      const conv = deps.store.getConversation(body.conversationId);
      if (!conv) return c.json({ error: "chat not found" }, 404);
      const nodes = activePath(deps.store.visibleNodes(conv), conv.activeLeafId);
      text = [
        conv.systemPrompt ?? "",
        ...nodes.flatMap((n) => [nodeText(n), ...n.content.flatMap((p) => (p.type === "attachment" ? [deps.uploads.text(p.file.sha) ?? ""] : []))]),
      ]
        .filter(Boolean)
        .join("\n\n");
    } else if (body?.sha) {
      text = deps.uploads.text(body.sha) ?? "";
      if (!text) return c.json({ error: "that file has no text (yet)" }, 400);
    }
    if (!text.trim()) return c.json({ error: "nothing to analyze" }, 400);

    // a local model only
    const models = await deps.providers.models();
    const local = (m: ModelInfo) => m.capabilities.chat && !m.capabilities.embedding && deps.providers.billingOf(m.provider) === "local";
    const wanted = [body?.modelRef, deps.defaultModel()].find((r) => r && models.some((m) => m.ref === r && local(m)));
    const model = models.find((m) => m.ref === wanted) ?? models.find(local);
    if (!model) return c.json({ error: "Finding names needs a local model (Ollama): text isn't sent to an online model for this." }, 400);
    const provider = deps.providers.get(parseModelRef(model.ref).provider)!;

    const found = new Map<string, { name: string; kind: PseudonymKind; aliases: Set<string> }>();
    const chunks: string[] = [];
    for (let i = 0; i < text.length && chunks.length < 12; i += CHUNK) chunks.push(text.slice(i, i + CHUNK));
    for (const chunk of chunks) {
      let reply = "";
      for await (const ev of provider.chat(
        { model: model.model, messages: [{ role: "user", content: findNamesPrompt(chunk) }], effort: "off", options: { temperature: 0 } },
        c.req.raw.signal,
      ) as AsyncIterable<ChatEvent>) {
        if (ev.type === "text_delta") reply += ev.text;
        if (ev.type === "done" && ev.stopReason === "error") return c.json({ error: ev.error ?? "the model failed" }, 502);
      }
      for (const n of parseFoundNames(reply)) {
        // only names that really occur in the text
        if (!chunk.toLowerCase().includes(n.name.toLowerCase()) && !n.aliases.some((a) => chunk.toLowerCase().includes(a.toLowerCase()))) continue;
        const key = n.name.toLowerCase();
        const cur = found.get(key) ?? { name: n.name, kind: n.kind, aliases: new Set<string>() };
        for (const a of n.aliases) if (chunk.toLowerCase().includes(a.toLowerCase())) cur.aliases.add(a);
        found.set(key, cur);
      }
    }
    const known = new Set(pseudonyms.list().flatMap((e) => [e.name, ...(e.aliases ?? [])].map((x) => x.toLowerCase())));
    const suggestions: PseudonymSuggestion[] = [...found.values()].map((f) => ({
      name: f.name,
      kind: f.kind,
      aliases: [...f.aliases],
      known: known.has(f.name.toLowerCase()),
    }));
    return c.json({ model: model.ref, suggestions });
  });
}
