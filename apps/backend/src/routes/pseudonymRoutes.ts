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

const KINDS: PseudonymKind[] = ["person", "org", "place", "other"];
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
    const body = (await c.req.json().catch(() => null)) as { names?: Array<{ name?: unknown; aliases?: unknown; kind?: unknown }> } | null;
    const names = (body?.names ?? []).flatMap((n) =>
      typeof n?.name === "string"
        ? [
            {
              name: n.name,
              aliases: Array.isArray(n.aliases) ? n.aliases.filter((a): a is string => typeof a === "string") : [],
              kind: KINDS.includes(n.kind as PseudonymKind) ? (n.kind as PseudonymKind) : undefined,
            },
          ]
        : [],
    );
    if (!names.length) return c.json({ error: "no names given" }, 400);
    pseudonyms.add(names);
    return c.json(view());
  });

  app.put("/api/pseudonyms/patterns", async (c) => {
    const b = (await c.req.json().catch(() => null)) as Partial<MaskPatterns> | null;
    if (!b) return c.json({ error: "invalid body" }, 400);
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
    const b = (await c.req.json().catch(() => null)) as { text?: string } | null;
    return c.json({ text: pseudonyms.preview(String(b?.text ?? "").slice(0, 20_000)) });
  });

  app.post("/api/pseudonyms/import", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { text?: string } | null;
    const names = parseNameList(body?.text ?? "");
    if (!names.length) return c.json({ error: 'no names found: one per line, e.g. "Anna Schmidt; Anna, Frau Schmidt"' }, 400);
    pseudonyms.add(names);
    return c.json({ ...view(), imported: names.length });
  });

  app.patch("/api/pseudonyms", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { name?: string; patch?: { name?: string; aliases?: string[]; kind?: PseudonymKind } } | null;
    if (!body?.name || !body.patch) return c.json({ error: "name and patch are needed" }, 400);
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
    const b = (await c.req.json().catch(() => null)) as { name?: unknown; status?: unknown } | null;
    if (typeof b?.name !== "string" || (b.status !== "auto" && b.status !== "ignored"))
      return c.json({ error: "name and status (auto or ignored) are needed" }, 400);
    pseudonyms.setFoundStatus(b.name, b.status);
    return c.json(pseudonyms.foundNames());
  });
  app.post("/api/pseudonyms/found/review", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { conversationId?: unknown } | null;
    if (typeof b?.conversationId !== "string") return c.json({ error: "conversationId is needed" }, 400);
    pseudonyms.reviewFound(b.conversationId);
    return c.json({ ok: true });
  });
  app.post("/api/pseudonyms/found/list", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { name?: unknown; aliases?: unknown } | null;
    if (typeof b?.name !== "string") return c.json({ error: "name is needed" }, 400);
    try {
      pseudonyms.promoteFound(b.name, Array.isArray(b.aliases) ? b.aliases.filter((a): a is string => typeof a === "string") : []);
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
    const body = (await c.req.json().catch(() => null)) as { conversationId?: string; sha?: string; text?: string; modelRef?: string } | null;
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
