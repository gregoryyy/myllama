// The Providers tab: each provider with its key, status and options, and adding one.
import { type ProviderSettingsView, type SettingsView } from "@myllama/core";
import { useState } from "react";
import { api } from "../../api.ts";
import { providerLabel } from "../../util.ts";
import { IconAlert, IconCheck } from "../ui/icons.tsx";
import { btn, btnPrimary } from "../ui/ui.tsx";
import { CommitInput, ErrorNote, Field, Toggle, input, useSettingsAction } from "./settingsKit.tsx";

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

export function ProvidersTab({ view }: { view: SettingsView }) {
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
