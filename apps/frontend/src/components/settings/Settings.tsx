// Settings page (DESIGN.md §8). Everything here writes to ~/.myllama/*.yaml (comments kept) or the
// secret store; edits made to those files by hand show up here live.
import { EFFORTS, type ConfigFileName, type Effort, type ModelInfo, type ProviderSettingsView, type SettingsOp, type SettingsView } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { formatTokens, providerLabel } from "../../util.ts";
import { IconAlert, IconCheck, IconKey } from "../ui/icons.tsx";
import { ModelPicker } from "../chat/ModelPicker.tsx";
import { PromptTab } from "./PromptTab.tsx";
import { MemoryTab } from "./MemoryTab.tsx";
import { VoiceTab } from "./VoiceTab.tsx";
import { ServicesTab } from "./ServicesTab.tsx";
import { RulesTab } from "./RulesTab.tsx";
import { ApisTab } from "./ApisTab.tsx";
import { OllamaTab } from "./OllamaTab.tsx";
import { McpTab } from "./McpTab.tsx";
import { PrivacyTab } from "./Privacy.tsx";
import { btn, btnPrimary } from "../ui/ui.tsx";

const TABS = [
  { id: "general", label: "General" },
  { id: "prompt", label: "Prompt" },
  { id: "memory", label: "Memory" },
  { id: "voice", label: "Voice" },
  { id: "providers", label: "Providers" },
  { id: "models", label: "Models" },
  { id: "ollama", label: "Local models" },
  { id: "search", label: "Search" },
  { id: "mcp", label: "MCP" },
  { id: "apis", label: "APIs" },
  { id: "privacy", label: "Privacy" },
  { id: "rules", label: "Rules" },
  { id: "services", label: "Services" },
  { id: "files", label: "Files" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const input =
  "w-full rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900 dark:focus:border-neutral-500";

/** Wraps settings mutations: updates the cache with the returned view, reports errors. */
function useSettingsAction() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<SettingsView>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const view = await fn();
      qc.setQueryData(["settings"], view);
      void qc.invalidateQueries({ queryKey: ["models"] });
      void qc.invalidateQueries({ queryKey: ["info"] });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { run, error, setError, busy };
}

function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
      <IconAlert size={16} className="mt-0.5 shrink-0" />
      <span className="break-words">{children}</span>
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="text-base font-semibold">{title}</h2>
      {description && <p className="mt-0.5 text-sm text-neutral-500">{description}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

function Field({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[14rem_1fr] sm:gap-4">
      <div>
        <div className="text-sm font-medium">{label}</div>
        {description && <div className="text-xs text-neutral-500">{description}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Text/number input that saves on blur or Enter, only when changed. */
function CommitInput({
  value,
  onCommit,
  type = "text",
  placeholder,
  ariaLabel,
}: {
  value: string;
  onCommit: (v: string) => void;
  type?: "text" | "number" | "url";
  placeholder?: string;
  ariaLabel: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <input
      aria-label={ariaLabel}
      className={input}
      type={type}
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(value);
      }}
    />
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${checked ? "bg-blue-600" : "bg-neutral-300 dark:bg-neutral-600"}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${checked ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

// ---------------------------------------------------------------- General (schema-driven)

interface JsonSchema {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  widget?: string;
}

function getIn(obj: unknown, path: string[]): unknown {
  return path.reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function SchemaField({
  path,
  schema,
  value,
  models,
  onSet,
}: {
  path: string[];
  schema: JsonSchema;
  value: unknown;
  models: ModelInfo[];
  onSet: (path: string[], value: unknown) => void;
}) {
  const label = schema.title ?? path.at(-1)!;
  let control: ReactNode;
  if (schema.widget === "model") {
    control = (
      <div className="rounded-lg border border-neutral-200 dark:border-neutral-700">
        <ModelPicker models={models} value={(value as string) ?? null} onChange={(ref) => onSet(path, ref)} placement="down" />
      </div>
    );
  } else if (schema.enum) {
    control = (
      <select aria-label={label} className={input} value={String(value ?? schema.default ?? "")} onChange={(e) => onSet(path, e.target.value)}>
        {schema.enum.map((v) => (
          <option key={String(v)} value={String(v)}>
            {String(v)}
          </option>
        ))}
      </select>
    );
  } else if (schema.type === "boolean") {
    control = <Toggle label={label} checked={Boolean(value ?? schema.default)} onChange={(v) => onSet(path, v)} />;
  } else if (schema.type === "integer" || schema.type === "number") {
    control = (
      <CommitInput
        ariaLabel={label}
        type="number"
        value={String(value ?? schema.default ?? "")}
        onCommit={(v) => onSet(path, v === "" ? undefined : schema.type === "integer" ? Math.round(Number(v)) : Number(v))}
      />
    );
  } else {
    control = <CommitInput ariaLabel={label} value={String(value ?? "")} onCommit={(v) => onSet(path, v === "" ? undefined : v)} />;
  }
  return (
    <Field label={label} description={schema.description}>
      {control}
    </Field>
  );
}

function GeneralTab({ view, models }: { view: SettingsView; models: ModelInfo[] }) {
  const { run, error } = useSettingsAction();
  const schema = view.configSchema as JsonSchema;
  const set = (path: string[], value: unknown) =>
    void run(() => api.patchSettings("config", [value === undefined ? { path, delete: true } : { path, value }]));
  return (
    <div>
      {error && (
        <div className="mb-4">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      {Object.entries(schema.properties ?? {}).map(([key, sec]) =>
        sec.properties ? (
          <Section key={key} title={sec.title ?? key} description={sec.description}>
            {Object.entries(sec.properties).map(([field, fs]) => (
              <SchemaField key={field} path={[key, field]} schema={fs} value={getIn(view.config, [key, field])} models={models} onSet={set} />
            ))}
          </Section>
        ) : null,
      )}
      <p className="text-xs text-neutral-500">
        Saved to <code className="break-all">{view.files.find((f) => f.name === "config")?.path}</code>. Other sections in that file are kept as they are.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- Providers

function keyStatusText(p: ProviderSettingsView, backend: SettingsView["secretsBackend"]): { text: string; warn?: boolean } {
  const k = p.key;
  if (!k) return { text: "" };
  if (k.source === "keychain") return { text: "Stored in the macOS Keychain" };
  if (k.source === "file") return { text: "Stored in secrets.env (mode 600)" };
  if (k.source === "env") return { text: "From an environment variable" };
  if (k.source === "literal")
    return { text: `A plain-text key is written in providers.yaml. Paste it here to move it to the ${backend === "keychain" ? "Keychain" : "secrets file"}.`, warn: true };
  return { text: "No key set" };
}

function ProviderCard({ p, backend }: { p: ProviderSettingsView; backend: SettingsView["secretsBackend"] }) {
  const { run, error, busy } = useSettingsAction();
  const [key, setKey] = useState("");
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const set = (path: (string | number)[], value: unknown) =>
    run(() => api.patchSettings("providers", [value === undefined ? { path: ["providers", p.id, ...path], delete: true } : { path: ["providers", p.id, ...path], value }]));
  const keyStatus = keyStatusText(p, backend);
  const showBaseUrl = p.type === "ollama" || p.type === "openai" || p.type === "mistral" || !!p.baseUrl;
  const supported = ["ollama", "anthropic", "openai", "mistral", "claude-code", "codex", "vibe"].includes(p.type);

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      const r = await api.testProvider(p.id);
      setTest(r.status.available ? { ok: true, text: `Connected${r.status.version ? ` (v${r.status.version})` : ""} · ${r.models} model${r.models === 1 ? "" : "s"}` } : { ok: false, text: r.status.error ?? "Unavailable" });
    } catch (err) {
      setTest({ ok: false, text: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const status = !p.enabled ? { cls: "bg-neutral-400", text: "Disabled" } : p.status.available ? { cls: "bg-green-500", text: "Connected" } : { cls: "bg-amber-500", text: p.status.error ?? "Unavailable" };

  return (
    <div className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-medium">{providerLabel(p.id)}</span>
            <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">{p.type}</span>
            {!p.builtIn && <span className="text-xs text-neutral-500">{p.id}</span>}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-neutral-500">
            <span className={`inline-block h-2 w-2 rounded-full ${status.cls}`} aria-hidden />
            <span className="truncate">{status.text}</span>
          </div>
        </div>
        {supported && <Toggle label={`Enable ${providerLabel(p.id)}`} checked={p.enabled} onChange={(v) => void set(["enabled"], v)} />}
      </div>

      {supported && p.enabled && (
        <div className="mt-4 space-y-3">
          {showBaseUrl && (
            <Field label="Base URL" description={
                p.type === "ollama"
                  ? "Where Ollama listens."
                  : p.type === "mistral"
                    ? "Leave empty for api.mistral.ai; https://api.eu.mistral.ai for the EU endpoint."
                    : p.builtIn
                      ? "Leave empty for api.openai.com."
                      : "The server's OpenAI-compatible endpoint."
              }
            >
              <CommitInput
                ariaLabel={`${p.id} base URL`}
                type="url"
                value={p.baseUrl ?? ""}
                placeholder={p.type === "ollama" ? "http://127.0.0.1:11434" : p.type === "mistral" ? "https://api.mistral.ai" : "https://api.openai.com/v1"}
                onCommit={(v) => void set(["baseUrl"], v.trim() || undefined)}
              />
            </Field>
          )}

          {p.key && (
            <Field label="API key" description={keyStatus.warn ? undefined : keyStatus.text}>
              {keyStatus.warn && (
                <div className="mb-2 text-xs text-amber-700 dark:text-amber-400">{keyStatus.text}</div>
              )}
              <form
                className="flex gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (await run(() => api.setProviderKey(p.id, key))) setKey("");
                }}
              >
                <input
                  aria-label={`${p.id} API key`}
                  className={input}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={p.key.set ? "•••••••• (enter a new key to replace it)" : "Paste API key"}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
                <button type="submit" className={btnPrimary} disabled={!key.trim() || busy}>
                  Save
                </button>
                {(p.key.source === "keychain" || p.key.source === "file") && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => confirm(`Remove the stored ${providerLabel(p.id)} API key?`) && void run(() => api.deleteProviderKey(p.id))}
                  >
                    Remove
                  </button>
                )}
              </form>
            </Field>
          )}

          {p.type === "claude-code" && (
            <p className="text-sm text-neutral-500">
              Uses your Claude Code login (claude.ai Pro or Max), not an API key, so answers count toward your plan's usage limits. In a chat, Claude Code's own
              tools, MCP servers, skills and settings are off and myllama's tools are offered instead; turn on Agent in a chat's header to let it work in a
              folder. Chat sessions are kept in <code className="break-all">~/.myllama/claude-code</code>. If it says you're not logged in, run{" "}
              <code>claude</code> in a terminal and log in. For personal use: Anthropic's terms don't allow offering claude.ai login in a product for others.
            </p>
          )}
          {p.type === "codex" && (
            <p className="text-sm text-neutral-500">
              Uses your Codex login (ChatGPT plan), not an API key, so answers count toward your plan's Codex limits. Install it with{" "}
              <code>npm install -g @openai/codex</code> and run <code>codex login</code>. In a chat it runs in a read-only sandbox; with Agent on, it edits files
              inside the chat's folder (no network) without asking per command, and myllama shows each command and change. myllama's own tools (library,
              skills, your MCP servers) are offered to it like to Claude, each call approved by myllama.
            </p>
          )}
          {p.type === "vibe" && (
            <p className="text-sm text-neutral-500">
              Uses your Mistral Vibe login (Le Chat Pro or Team), not an API key, so answers count toward your plan's limits. Install it with{" "}
              <code>uv tool install --python 3.14 mistral-vibe</code> and run <code>vibe</code> once to sign in. Answers arrive in one piece when Vibe is done.
              In a chat Vibe's own tools are off; with Agent on it works in the chat's folder, and since nobody can approve a call while it runs, calls that need
              approval are denied and listed in the answer ("ask"), or file edits are let through ("edits"). myllama's own tools (library, skills, your MCP
              servers) are offered to it through Vibe's agent socket. Models: <code>default</code> is Vibe's own choice; add aliases under{" "}
              <code>models:</code> in providers.yaml.
            </p>
          )}
          {p.type === "mistral" && (
            <p className="text-sm text-neutral-500">
              Mistral's API (La Plateforme), billed per token. Prices aren't built in: add them per model in models.yaml (<code>pricing:</code>) to see costs in Stats.
            </p>
          )}
          {p.type === "anthropic" && (
            <>
              <Field label="Refusal fallbacks" description="If a model declines, retry on a fallback model in the same request (supported models only).">
                <Toggle label="Refusal fallbacks" checked={p.options.refusalFallbacks !== "off"} onChange={(v) => void set(["refusalFallbacks"], v ? "default" : "off")} />
              </Field>
              <Field label="Prompt caching" description="Cache the conversation prefix to cut cost and latency on follow-ups.">
                <Toggle label="Prompt caching" checked={p.options.promptCaching !== false} onChange={(v) => void set(["promptCaching"], v)} />
              </Field>
            </>
          )}
          {p.type === "openai" && !p.builtIn && (
            <Field label="API style" description="Most local servers only support Chat Completions.">
              <select aria-label={`${p.id} API style`} className={input} value={p.api ?? "chat"} onChange={(e) => void set(["api"], e.target.value)}>
                <option value="chat">Chat Completions</option>
                <option value="responses">Responses</option>
              </select>
            </Field>
          )}
        </div>
      )}

      {!supported && <p className="mt-3 text-sm text-neutral-500">This provider type arrives in a later milestone.</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {supported && p.enabled && (
          <button type="button" className={btn} onClick={runTest} disabled={testing}>
            {testing ? "Testing…" : "Test connection"}
          </button>
        )}
        {!p.builtIn && (
          <button
            type="button"
            className={`${btn} text-red-700 dark:text-red-400`}
            onClick={() => confirm(`Remove ${p.id} from providers.yaml?`) && void run(() => api.patchSettings("providers", [{ path: ["providers", p.id], delete: true }]))}
          >
            Remove provider
          </button>
        )}
        {test && (
          <span className={`flex items-center gap-1 text-sm ${test.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}>
            {test.ok ? <IconCheck size={14} /> : <IconAlert size={14} />}
            {test.text}
          </span>
        )}
      </div>
      {error && (
        <div className="mt-3">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </div>
  );
}

function AddProvider({ existing }: { existing: string[] }) {
  const { run, error, setError, busy } = useSettingsAction();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [baseUrl, setBaseUrl] = useState("http://127.0.0.1:1234/v1");
  const [apiStyle, setApiStyle] = useState<"chat" | "responses">("chat");
  const [key, setKey] = useState("");
  if (!open)
    return (
      <button type="button" className={btn} onClick={() => setOpen(true)}>
        Add an OpenAI-compatible server…
      </button>
    );
  const idOk = /^[a-z0-9][a-z0-9-]{0,31}$/.test(id) && !existing.includes(id);
  return (
    <form
      className="space-y-3 rounded-xl border border-dashed border-neutral-300 p-4 dark:border-neutral-700"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!idOk) return setError("Use a new id of lowercase letters, digits and dashes.");
        const ok = await run(() => api.patchSettings("providers", [{ path: ["providers", id], value: { type: "openai", baseUrl, api: apiStyle, enabled: true } }]));
        if (ok && key.trim()) await run(() => api.setProviderKey(id, key.trim()));
        if (ok) {
          setOpen(false);
          setId("");
          setKey("");
        }
      }}
    >
      <div className="text-sm font-medium">OpenAI-compatible server (LM Studio, vLLM, llama.cpp, OpenRouter…)</div>
      <Field label="Id" description="Used in model references, e.g. lmstudio:qwen3">
        <input aria-label="New provider id" className={input} value={id} onChange={(e) => setId(e.target.value.toLowerCase())} placeholder="lmstudio" />
      </Field>
      <Field label="Base URL">
        <input aria-label="New provider base URL" className={input} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      </Field>
      <Field label="API style">
        <select aria-label="New provider API style" className={input} value={apiStyle} onChange={(e) => setApiStyle(e.target.value as "chat" | "responses")}>
          <option value="chat">Chat Completions</option>
          <option value="responses">Responses</option>
        </select>
      </Field>
      <Field label="API key" description="Optional; many local servers need none.">
        <input aria-label="New provider API key" className={input} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
      </Field>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex gap-2">
        <button type="submit" className={btnPrimary} disabled={busy || !id || !baseUrl}>
          Add
        </button>
        <button type="button" className={btn} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ProvidersTab({ view }: { view: SettingsView }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-neutral-500">
        Keys are stored in the {view.secretsBackend === "keychain" ? "macOS Keychain" : "secrets file"} and referenced from providers.yaml as{" "}
        <code>{"${keychain:name}"}</code>; they are never sent to the browser. Environment variables (<code>ANTHROPIC_API_KEY</code>,{" "}
        <code>OPENAI_API_KEY</code>) work too.
      </p>
      {view.providers.map((p) => (
        <ProviderCard key={p.id} p={p} backend={view.secretsBackend} />
      ))}
      <AddProvider existing={view.providers.map((p) => p.id)} />
    </div>
  );
}

// ---------------------------------------------------------------- Models

type OverrideDraft = {
  numCtx: string;
  keepAlive: string;
  contextWindow: string;
  maxOutputTokens: string;
  temperature: string;
  inputPerMTok: string;
  outputPerMTok: string;
  effortLevels: Effort[] | null;
};

function draftFrom(o: Record<string, unknown> | undefined): OverrideDraft {
  const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));
  const pricing = (o?.pricing ?? {}) as Record<string, unknown>;
  return {
    numCtx: s(o?.numCtx),
    keepAlive: s(o?.keepAlive),
    contextWindow: s(o?.contextWindow),
    maxOutputTokens: s(o?.maxOutputTokens),
    temperature: s(o?.temperature),
    inputPerMTok: s(pricing.inputPerMTok),
    outputPerMTok: s(pricing.outputPerMTok),
    effortLevels: Array.isArray(o?.effortLevels) ? (o!.effortLevels as Effort[]) : null,
  };
}

function overrideFrom(d: OverrideDraft, m: ModelInfo): Record<string, unknown> {
  const n = (v: string) => (v.trim() === "" ? undefined : Number(v));
  const out: Record<string, unknown> = {};
  if (m.provider === "ollama") {
    if (n(d.numCtx) !== undefined) out.numCtx = Math.round(n(d.numCtx)!);
    if (d.keepAlive.trim()) out.keepAlive = d.keepAlive.trim();
  } else if (n(d.contextWindow) !== undefined) out.contextWindow = Math.round(n(d.contextWindow)!);
  if (n(d.maxOutputTokens) !== undefined) out.maxOutputTokens = Math.round(n(d.maxOutputTokens)!);
  if (n(d.temperature) !== undefined) out.temperature = n(d.temperature);
  if (d.effortLevels) out.effortLevels = d.effortLevels;
  if (n(d.inputPerMTok) !== undefined || n(d.outputPerMTok) !== undefined) out.pricing = { inputPerMTok: n(d.inputPerMTok) ?? 0, outputPerMTok: n(d.outputPerMTok) ?? 0 };
  return out;
}

function ModelRow({ m, override }: { m: ModelInfo; override: Record<string, unknown> | undefined }) {
  const { run, error, busy } = useSettingsAction();
  const [open, setOpen] = useState(false);
  const [d, setD] = useState(() => draftFrom(override));
  useEffect(() => setD(draftFrom(override)), [override]);
  const upd = (k: keyof OverrideDraft, v: string) => setD((x) => ({ ...x, [k]: v }));
  const save = async () => {
    const value = overrideFrom(d, m);
    const op: SettingsOp = Object.keys(value).length ? { path: ["overrides", m.ref], value } : { path: ["overrides", m.ref], delete: true };
    if (await run(() => api.patchSettings("models", [op]))) setOpen(false);
  };
  const levels = m.capabilities.effortLevels;
  const small = "w-full rounded-md border border-neutral-200 bg-white px-2 py-1 text-sm dark:border-neutral-700 dark:bg-neutral-900";
  const numField = (k: keyof OverrideDraft, label: string, placeholder?: string) => (
    <label className="block text-xs text-neutral-500">
      {label}
      <input aria-label={`${m.ref} ${label}`} className={small} type="number" value={d[k] as string} placeholder={placeholder} onChange={(e) => upd(k, e.target.value)} />
    </label>
  );

  return (
    <div className="border-b border-neutral-100 py-2 last:border-0 dark:border-neutral-800">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm">
            {m.displayName}
            {override && <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-xs text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">customized</span>}
          </div>
          <div className="truncate text-xs text-neutral-500">
            {[m.ref, m.contextWindow ? `${formatTokens(m.contextWindow)} ctx` : "context unknown", levels.length ? `effort: ${levels.join("/")}` : null].filter(Boolean).join(" · ")}
          </div>
        </div>
        <button type="button" className={btn} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Close" : "Customize"}
        </button>
      </div>
      {open && (
        <div className="mt-3 space-y-3 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-900">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {m.provider === "ollama" ? (
              <>
                {numField("numCtx", "Context (num_ctx)", m.contextWindow ? String(m.contextWindow) : undefined)}
                <label className="block text-xs text-neutral-500">
                  Keep alive
                  <input aria-label={`${m.ref} keep alive`} className={small} value={d.keepAlive} placeholder="5m" onChange={(e) => upd("keepAlive", e.target.value)} />
                </label>
              </>
            ) : (
              numField("contextWindow", "Context window", m.contextWindow ? String(m.contextWindow) : undefined)
            )}
            {numField("maxOutputTokens", "Max output", m.maxOutput ? String(m.maxOutput) : undefined)}
            {m.provider !== "anthropic" && numField("temperature", "Temperature")}
            {numField("inputPerMTok", "$ / 1M in")}
            {numField("outputPerMTok", "$ / 1M out")}
          </div>
          <div>
            <div className="mb-1 text-xs text-neutral-500">Effort levels {d.effortLevels ? "(custom)" : "(detected)"}</div>
            <div className="flex flex-wrap gap-3">
              {EFFORTS.map((e) => {
                const current = d.effortLevels ?? levels;
                return (
                  <label key={e} className="flex items-center gap-1 text-sm">
                    <input
                      type="checkbox"
                      checked={current.includes(e)}
                      onChange={(ev) => {
                        const next = ev.target.checked ? [...current, e] : current.filter((x) => x !== e);
                        setD((x) => ({ ...x, effortLevels: EFFORTS.filter((l) => next.includes(l)) }));
                      }}
                    />
                    {e}
                  </label>
                );
              })}
              {d.effortLevels && (
                <button type="button" className="text-xs underline" onClick={() => setD((x) => ({ ...x, effortLevels: null }))}>
                  use detected
                </button>
              )}
            </div>
          </div>
          {error && <ErrorNote>{error}</ErrorNote>}
          <div className="flex gap-2">
            <button type="button" className={btnPrimary} onClick={save} disabled={busy}>
              Save
            </button>
            {override && (
              <button type="button" className={btn} disabled={busy} onClick={() => void run(() => api.patchSettings("models", [{ path: ["overrides", m.ref], delete: true }]))}>
                Reset to detected
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ModelsTab({ view, models }: { view: SettingsView; models: ModelInfo[] }) {
  const [q, setQ] = useState("");
  const chat = useMemo(() => models.filter((m) => m.capabilities.chat && m.ref.toLowerCase().includes(q.toLowerCase())), [models, q]);
  const groups = useMemo(() => {
    const g = new Map<string, ModelInfo[]>();
    for (const m of chat) g.set(m.provider, [...(g.get(m.provider) ?? []), m]);
    return [...g];
  }, [chat]);
  return (
    <div>
      <p className="mb-3 text-sm text-neutral-500">
        Overrides are saved to models.yaml. Use them for a larger Ollama context, a context window or pricing the provider doesn't report, or to change which effort
        levels a model offers.
      </p>
      <input aria-label="Filter models" className={`${input} mb-4`} placeholder="Filter models" value={q} onChange={(e) => setQ(e.target.value)} />
      {groups.length === 0 && <p className="text-sm text-neutral-500">No models. Check the Providers tab.</p>}
      {groups.map(([provider, list]) => (
        <Section key={provider} title={providerLabel(provider)}>
          <div>
            {list.map((m) => (
              <ModelRow key={m.ref} m={m} override={view.modelOverrides[m.ref]} />
            ))}
          </div>
        </Section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Search

function SearchKeyRow({ name, label, status }: { name: "brave" | "tavily"; label: string; status: SettingsView["search"]["keys"]["brave"] }) {
  const { run, error, busy } = useSettingsAction();
  const [key, setKey] = useState("");
  const where = status.source === "keychain" ? "Stored in the macOS Keychain" : status.source === "file" ? "Stored in secrets.env" : status.source === "env" ? "From an environment variable" : "No key set";
  return (
    <Field label={`${label} API key`} description={where}>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => api.setSearchKey(name, key))) setKey("");
        }}
      >
        <input
          aria-label={`${label} API key`}
          className={input}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={status.set ? "•••••••• (enter a new key to replace it)" : "Paste API key"}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button type="submit" className={btnPrimary} disabled={!key.trim() || busy}>
          Save
        </button>
        {(status.source === "keychain" || status.source === "file") && (
          <button type="button" className={btn} disabled={busy} onClick={() => confirm(`Remove the stored ${label} key?`) && void run(() => api.deleteSearchKey(name))}>
            Remove
          </button>
        )}
      </form>
      {error && (
        <div className="mt-2">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </Field>
  );
}

function SearchTab({ view }: { view: SettingsView }) {
  const { run, error } = useSettingsAction();
  const sv = view.search;
  const [query, setQuery] = useState("ollama release notes");
  const [test, setTest] = useState<{ ok: boolean; text: string; results?: Array<{ title: string; url: string }> } | null>(null);
  const [testing, setTesting] = useState(false);
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      const r = await api.testSearch(query);
      setTest(r.ok ? { ok: true, text: `${r.provider}: ${r.results?.length ?? 0} results`, results: r.results } : { ok: false, text: r.error ?? "failed" });
    } catch (err) {
      setTest({ ok: false, text: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };
  return (
    <div>
      <p className="mb-4 text-sm text-neutral-500">
        With <strong>Web</strong> on in the composer, myllama searches the web with your message before the model answers and gives it the results as numbered sources.
        This works with every model. Settings are saved under <code>search:</code> in config.yaml.
      </p>
      {error && (
        <div className="mb-4">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      <Section title="Provider" description={sv.active ? `In use now: ${sv.providers.find((p) => p.id === sv.active)?.name ?? sv.active}` : "No provider is usable yet."}>
        <Field label="Search with" description="Auto tries SearXNG (if set up), then Brave or Tavily (if a key is set), then DuckDuckGo, then Wikipedia.">
          <select
            aria-label="Search provider"
            className={input}
            value={sv.provider}
            onChange={(e) => void run(() => api.patchSettings("config", [{ path: ["search", "provider"], value: e.target.value }]))}
          >
            <option value="auto">Auto</option>
            {sv.providers.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.available}>
                {p.name}
                {p.available ? "" : ` (${p.reason})`}
              </option>
            ))}
          </select>
        </Field>
        <Field label="SearXNG URL" description="Your own instance with JSON output enabled (see services/searxng).">
          <CommitInput
            ariaLabel="SearXNG URL"
            type="url"
            placeholder="http://127.0.0.1:8888"
            value={sv.searxngUrl ?? ""}
            onCommit={(v) =>
              void run(() =>
                api.patchSettings("config", [v.trim() ? { path: ["search", "searxng", "url"], value: v.trim() } : { path: ["search", "searxng", "url"], delete: true }]),
              )
            }
          />
        </Field>
        <SearchKeyRow name="brave" label="Brave Search" status={sv.keys.brave} />
        <SearchKeyRow name="tavily" label="Tavily" status={sv.keys.tavily} />
      </Section>
      <Section title="Providers">
        <ul className="space-y-2">
          {sv.providers.map((p) => (
            <li key={p.id} className="flex items-start gap-2 text-sm">
              <span className={`mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full ${p.available ? "bg-green-500" : "bg-neutral-300 dark:bg-neutral-600"}`} aria-hidden />
              <span>
                <span className="font-medium">{p.name}</span> <span className="text-neutral-500">— {p.description}</span>
                {!p.available && <span className="text-neutral-400"> ({p.reason})</span>}
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Try it">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void runTest();
          }}
        >
          <input aria-label="Test search query" className={input} value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="submit" className={btn} disabled={testing || !query.trim()}>
            {testing ? "Searching…" : "Search"}
          </button>
        </form>
        {test && (
          <div className={`text-sm ${test.ok ? "" : "text-red-700 dark:text-red-400"}`}>
            <div className="mb-1">{test.text}</div>
            {test.results && (
              <ol className="list-decimal space-y-0.5 pl-5">
                {test.results.map((r) => (
                  <li key={r.url}>
                    <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline dark:text-blue-400">
                      {r.title}
                    </a>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------- Files

function FilesTab({ view }: { view: SettingsView }) {
  const [name, setName] = useState<ConfigFileName>("config");
  const raw = useQuery({ queryKey: ["settings-raw", name], queryFn: () => api.rawSettings(name) });
  const [text, setText] = useState("");
  const { run, error, busy } = useSettingsAction();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (raw.data) setText(raw.data.text);
  }, [raw.data]);
  const file = view.files.find((f) => f.name === name)!;
  const dirty = raw.data !== undefined && text !== raw.data.text;
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        {view.files.map((f) => (
          <button
            key={f.name}
            type="button"
            onClick={() => setName(f.name)}
            className={`rounded-lg px-3 py-1.5 text-sm ${f.name === name ? "bg-neutral-200 dark:bg-neutral-800" : "hover:bg-neutral-100 dark:hover:bg-neutral-900"}`}
          >
            {f.name}.yaml {f.error && <span className="text-red-600">•</span>}
          </button>
        ))}
      </div>
      <div className="mb-2 text-xs text-neutral-500">
        <code>{file.path}</code> {file.exists ? "" : "(not created yet: defaults apply)"}
      </div>
      {file.error && (
        <div className="mb-3">
          <ErrorNote>This file has an error, so its last valid version is still in use: {file.error}</ErrorNote>
        </div>
      )}
      <textarea
        aria-label={`${name}.yaml`}
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setSaved(false);
        }}
        className="h-[50vh] w-full resize-y rounded-lg border border-neutral-200 bg-neutral-50 p-3 font-mono text-[13px] leading-5 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900"
      />
      {error && (
        <div className="mt-2">
          <ErrorNote>Not saved: {error}</ErrorNote>
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          className={btnPrimary}
          disabled={!dirty || busy}
          onClick={async () => {
            if (await run(() => api.putRawSettings(name, text))) {
              setSaved(true);
              void raw.refetch();
            }
          }}
        >
          Save
        </button>
        <button type="button" className={btn} disabled={!dirty} onClick={() => raw.data && setText(raw.data.text)}>
          Revert
        </button>
        {saved && !dirty && <span className="text-sm text-green-700 dark:text-green-400">Saved</span>}
        <span className="text-xs text-neutral-500">Validated before saving. A full editor arrives in M4.</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- page

export function SettingsPage({ tab, models }: { tab: string | null; models: ModelInfo[] }) {
  const active: TabId = (TABS.find((t) => t.id === tab)?.id ?? "general") as TabId;
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const fileErrors = settings.data?.files.filter((f) => f.error) ?? [];

  return (
    <div className="h-full overflow-y-auto">
      <div className={`mx-auto px-4 pb-16 pt-2 ${active === "prompt" || active === "ollama" ? "max-w-5xl" : "max-w-3xl"}`}>
        <h1 className="mb-4 text-2xl font-semibold tracking-tight">Settings</h1>
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-neutral-200 dark:border-neutral-800" aria-label="Settings sections">
          {TABS.map((t) => (
            <a
              key={t.id}
              href={`/settings/${t.id}`}
              onClick={(e) => {
                e.preventDefault();
                navigate(`/settings/${t.id}`, { replace: true });
              }}
              aria-current={t.id === active ? "page" : undefined}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm ${
                t.id === active ? "border-neutral-900 font-medium dark:border-neutral-100" : "border-transparent text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
              }`}
            >
              {t.label}
            </a>
          ))}
        </nav>
        {settings.isError && <ErrorNote>Couldn't load settings: {(settings.error as Error).message}</ErrorNote>}
        {fileErrors.length > 0 && active !== "files" && (
          <div className="mb-4">
            <ErrorNote>
              {fileErrors.map((f) => `${f.name}.yaml: ${f.error}`).join(" · ")} — fix it in the Files tab; the last valid settings are in use.
            </ErrorNote>
          </div>
        )}
        {settings.data && (
          <>
            {active === "general" && <GeneralTab view={settings.data} models={models} />}
            {active === "prompt" && <PromptTab />}
            {active === "memory" && <MemoryTab />}
            {active === "voice" && <VoiceTab />}
            {active === "services" && <ServicesTab />}
            {active === "rules" && <RulesTab />}
            {active === "apis" && <ApisTab />}
            {active === "ollama" && <OllamaTab />}
            {active === "providers" && <ProvidersTab view={settings.data} />}
            {active === "models" && <ModelsTab view={settings.data} models={models} />}
            {active === "search" && <SearchTab view={settings.data} />}
            {active === "mcp" && <McpTab />}
            {active === "privacy" && <PrivacyTab />}
            {active === "files" && <FilesTab view={settings.data} />}
          </>
        )}
        <p className="mt-10 text-xs text-neutral-500">
          <IconKey size={12} className="mr-1 inline-block align-[-1px]" />
          Settings live in <code className="break-all">{settings.data?.home ?? "~/.myllama"}</code>; edits made there by hand appear here immediately.
        </p>
      </div>
    </div>
  );
}
