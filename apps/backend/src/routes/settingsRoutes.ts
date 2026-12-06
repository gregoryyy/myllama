// Settings, secrets and live-update routes (ARCH.md §3, §9).
import { broadcast, subscribe, type ServerEvent } from "@myllama/kernel/events";
import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { ConfigFileName, ProviderSettingsView, SettingsView } from "@myllama/core";
import { FILE_NAMES, HOME, type Settings } from "../config.ts";
import { SUBSCRIPTION_TYPES, type Providers } from "../providers.ts";
import { webSearch } from "@myllama/search";
import { searchSettings, searchView } from "../search.ts";
import { SECRET_NAME, type Secrets } from "../secrets.ts";

const KEYED_TYPES = new Set(["anthropic", "openai", "mistral"]);
const KEYCHAIN_REF = /^\$\{keychain:([a-z0-9][a-z0-9_-]*)\}$/;

const Op = z.union([
  z.object({ path: z.array(z.union([z.string(), z.number()])).min(1), value: z.unknown() }),
  z.object({ path: z.array(z.union([z.string(), z.number()])).min(1), delete: z.literal(true) }),
]);
const PatchBody = z.object({ ops: z.array(Op).min(1).max(100) });
const RawBody = z.object({ text: z.string().max(1_000_000) });
const KeyBody = z.object({ value: z.string().min(1).max(10_000) });

function fileName(raw: string): ConfigFileName | null {
  return (FILE_NAMES as string[]).includes(raw) ? (raw as ConfigFileName) : null;
}

function extensionView(providers: Providers, id: string, type: string): ProviderSettingsView["extension"] {
  const x = providers.extensionOf(id);
  if (x) return { added: true, id: x.extension, risk: x.risk, accepted: x.accepted };
  return SUBSCRIPTION_TYPES.has(type) ? { added: false, id: type, accepted: null } : undefined;
}

export async function settingsView(settings: Settings, secrets: Secrets, providers: Providers): Promise<SettingsView> {
  const statuses = await providers.statuses();
  const views: ProviderSettingsView[] = settings.config.providers.map((pc) => {
    const ref = pc.apiKey;
    const isRef = !!ref && /^\$\{/.test(ref.trim());
    const secretName = (ref && KEYCHAIN_REF.exec(ref.trim())?.[1]) ?? pc.id;
    const needsKey = KEYED_TYPES.has(pc.type);
    return {
      id: pc.id,
      type: pc.type as ProviderSettingsView["type"],
      enabled: pc.enabled,
      baseUrl: pc.baseUrl,
      api: pc.api,
      apiKeyRef: isRef ? ref : undefined,
      secretName: needsKey ? secretName : undefined,
      key: needsKey ? secrets.status(secretName, ref) : null,
      status: statuses.find((s) => s.id === pc.id) ?? { id: pc.id, available: false },
      builtIn: pc.builtIn,
      extension: extensionView(providers, pc.id, pc.type),
      options: {
        ...pc.options,
        ...(pc.refusalFallbacks ? { refusalFallbacks: pc.refusalFallbacks } : {}),
        ...(pc.promptCaching !== undefined ? { promptCaching: pc.promptCaching } : {}),
      },
    };
  });
  return {
    home: HOME,
    files: FILE_NAMES.map((n) => {
      const st = settings.fileState(n);
      return { name: n, path: settings.path(n), exists: st.exists, error: st.error };
    }),
    config: settings.data("config") as Record<string, unknown>,
    configSchema: settings.configJsonSchema(),
    providers: views,
    modelOverrides: settings.data("models").overrides as Record<string, Record<string, unknown>>,
    secretsBackend: secrets.backend,
    search: searchView(settings, secrets),
  };
}

export function mountSettingsRoutes(app: Hono, settings: Settings, secrets: Secrets, providers: Providers): void {
  // live updates: config files changed (by the UI or by hand), keys changed
  settings.on("change", () => {
    providers.rebuild(settings.config);
    broadcast({ type: "config_changed" });
  });
  const keysChanged = () => {
    providers.rebuild(settings.config);
    broadcast({ type: "config_changed" });
  };

  const view = async () => settingsView(settings, secrets, providers);
  const fail = (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) });

  app.get("/api/settings", async (c) => c.json(await view()));

  app.patch("/api/settings/:file", async (c) => {
    const name = fileName(c.req.param("file"));
    if (!name) return c.json({ error: "unknown settings file" }, 404);
    const body = PatchBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid body" }, 400);
    try {
      settings.apply(name, body.data.ops);
    } catch (err) {
      return c.json(fail(err), 400);
    }
    return c.json(await view());
  });

  app.get("/api/settings/:file/raw", (c) => {
    const name = fileName(c.req.param("file"));
    if (!name) return c.json({ error: "unknown settings file" }, 404);
    return c.json({ path: settings.path(name), text: settings.readRaw(name) });
  });

  app.put("/api/settings/:file/raw", async (c) => {
    const name = fileName(c.req.param("file"));
    if (!name) return c.json({ error: "unknown settings file" }, 404);
    const body = RawBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid body" }, 400);
    try {
      settings.writeRaw(name, body.data.text);
    } catch (err) {
      return c.json(fail(err), 400);
    }
    return c.json(await view());
  });

  /** Store a provider's API key in the secret store and point providers.yaml at it. */
  app.put("/api/providers/:id/key", async (c) => {
    const pc = settings.config.providers.find((p) => p.id === c.req.param("id"));
    if (!pc) return c.json({ error: "unknown provider" }, 404);
    if (!KEYED_TYPES.has(pc.type)) return c.json({ error: "this provider doesn't use an API key" }, 400);
    const body = KeyBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid body" }, 400);
    const existing = pc.apiKey ? KEYCHAIN_REF.exec(pc.apiKey.trim())?.[1] : undefined;
    const secretName = existing ?? pc.id;
    if (!SECRET_NAME.test(secretName)) return c.json({ error: "invalid secret name" }, 400);
    try {
      secrets.set(secretName, body.data.value);
      // a literal key or env reference in the file is replaced by the keychain reference
      if (!existing) settings.apply("providers", [{ path: ["providers", pc.id, "apiKey"], value: `\${keychain:${secretName}}` }]);
    } catch (err) {
      return c.json(fail(err), 400);
    }
    keysChanged();
    return c.json(await view());
  });

  app.delete("/api/providers/:id/key", async (c) => {
    const pc = settings.config.providers.find((p) => p.id === c.req.param("id"));
    if (!pc) return c.json({ error: "unknown provider" }, 404);
    const name = pc.apiKey ? KEYCHAIN_REF.exec(pc.apiKey.trim())?.[1] : undefined;
    if (!name) return c.json({ error: "this key isn't stored by myllama (it comes from an environment variable or the file)" }, 400);
    secrets.delete(name);
    keysChanged();
    return c.json(await view());
  });

  /** Accept (or withdraw) a provider extension's terms (M35): the user uses it at their own risk. */
  app.put("/api/providers/:id/terms", async (c) => {
    const id = c.req.param("id");
    const x = providers.extensionOf(id);
    if (!x?.risk) return c.json({ error: "this provider has no terms to accept" }, 400);
    const body = (await c.req.json().catch(() => null)) as { accepted?: unknown } | null;
    if (typeof body?.accepted !== "boolean") return c.json({ error: "invalid body" }, 400);
    try {
      settings.apply("providers", [
        body.accepted
          ? { path: ["providers", id, "termsAccepted"], value: new Date().toISOString().slice(0, 10) }
          : { delete: true, path: ["providers", id, "termsAccepted"] },
      ]);
    } catch (err) {
      return c.json(fail(err), 400);
    }
    keysChanged();
    return c.json(await view());
  });

  app.post("/api/providers/:id/test", async (c) => {
    const id = c.req.param("id");
    providers.forgetStatus(id);
    const status = await providers.status(id);
    let models = 0;
    if (status.available) models = (await providers.models(true)).filter((m) => m.provider === id).length;
    return c.json({ status, models });
  });

  // web search keys (Brave, Tavily) live in the secret store like provider keys
  app.put("/api/search/keys/:name", async (c) => {
    const name = c.req.param("name");
    if (name !== "brave" && name !== "tavily") return c.json({ error: "unknown search key" }, 404);
    const body = KeyBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid body" }, 400);
    try {
      secrets.set(name, body.data.value);
    } catch (err) {
      return c.json(fail(err), 400);
    }
    keysChanged();
    return c.json(await view());
  });

  app.delete("/api/search/keys/:name", async (c) => {
    const name = c.req.param("name");
    if (name !== "brave" && name !== "tavily") return c.json({ error: "unknown search key" }, 404);
    secrets.delete(name);
    keysChanged();
    return c.json(await view());
  });

  app.post("/api/search/test", async (c) => {
    const body = z.object({ query: z.string().min(1).max(400) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid body" }, 400);
    try {
      const r = await webSearch(body.data.query, searchSettings(settings, secrets), { limit: 5 });
      return c.json({ ok: true, provider: r.provider, results: r.results, errors: r.errors });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message });
    }
  });

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const send = (e: ServerEvent) => void stream.writeSSE({ data: JSON.stringify(e) }).catch(() => undefined);
      const unsubscribe = subscribe(send);
      stream.onAbort(unsubscribe);
      send({ type: "hello" });
      while (!stream.aborted) {
        await stream.sleep(25_000);
        if (!stream.aborted) await stream.writeSSE({ event: "ping", data: "{}" }).catch(() => undefined);
      }
      unsubscribe();
    }),
  );
}
