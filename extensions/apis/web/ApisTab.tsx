// Settings → APIs (ROAD.md §2 M18): an OpenAPI 3 spec (URL or file) becomes tools, one per
// operation you tick. Keys go to the secret store; apis.yaml only holds a reference. Calls that only
// read run by themselves, the others ask first (change it per operation).
import type { ToolPolicy } from "@myllama/core";
import type { ApiInfo } from "../types.ts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FileEditor } from "@myllama/ui/host";
import { btnPrimarySm, btnSm, input } from "@myllama/ui/ui";
import { api } from "./api.ts";

type View = { file: string; error: string | null; apis: ApiInfo[] };
const POLICY: Record<ToolPolicy, string> = { auto: "runs", ask: "asks first", deny: "off" };

const LEARNED: Record<NonNullable<ApiInfo["learned"]>["status"], string> = {
  draft: "being learned in a chat",
  pending: "waiting in the memory inbox",
  accepted: "kept: chats that name it get its operations",
  stale: "out of date: a call failed as if the API changed, so the model reads the docs again",
  rejected: "turned down: not offered in chats",
};

/** An API the model learned (M46): how it stands, its version and the docs it came from. */
function LearnedLine({ l }: { l: NonNullable<ApiInfo["learned"]> }) {
  return (
    <div className="text-xs text-neutral-500">
      Learned by the model (version {l.version}) · <span className={l.status === "stale" ? "text-amber-700 dark:text-amber-400" : ""}>{LEARNED[l.status]}</span>
      {l.summary ? ` · ${l.summary}` : ""}
      {l.docs.map((d) => (
        <a key={d} href={d} target="_blank" rel="noreferrer" className="ml-1 underline">
          docs
        </a>
      ))}
    </div>
  );
}

function ApiCard({ a, onError }: { a: ApiInfo; onError: (e: string | null) => void }) {
  const qc = useQueryClient();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<View>) => {
    onError(null);
    setBusy(true);
    try {
      qc.setQueryData(["apis"], await f());
      void qc.invalidateQueries({ queryKey: ["tools"] });
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const chosen = a.operations.filter((o) => o.chosen).map((o) => o.id);
  const toggleOp = (id: string, on: boolean) => run(() => api.chooseApiOperations(a.name, on ? [...chosen, id] : chosen.filter((x) => x !== id)));
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{a.name}</span>
        {a.title !== a.name && <span className="text-sm text-neutral-500">{a.title}</span>}
        <span
          className={`rounded-full px-2 py-0.5 text-xs ${
            a.status === "ready"
              ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
              : a.status === "error"
                ? "bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                : "bg-neutral-100 text-neutral-500 dark:bg-neutral-800"
          }`}
        >
          {a.status === "ready"
            ? `${chosen.length} of ${a.operations.length} operations`
            : a.status === "error"
              ? "Problem"
              : a.status === "loading"
                ? "Loading"
                : "Off"}
        </span>
        <span className="flex-1" />
        <label className="flex items-center gap-1 text-xs">
          <input type="checkbox" checked={a.enabled} onChange={(e) => void run(() => api.setApiEnabled(a.name, e.target.checked))} />
          on
        </label>
        <button type="button" className={btnSm} disabled={busy} onClick={() => void run(() => api.reloadApi(a.name))}>
          Reload spec
        </button>
        <button type="button" className="text-xs text-neutral-400 hover:text-red-600" onClick={() => void run(() => api.deleteApi(a.name))}>
          Remove
        </button>
      </div>
      <div className="text-xs text-neutral-500">
        {a.spec}
        {a.baseUrl ? ` · calls ${a.baseUrl}` : ""}
        {a.auth !== "none" ? ` · key: ${a.auth}${a.keySet ? " (stored)" : " (not set)"}` : " · no key"}
      </div>
      {a.local && (
        <label className="flex items-center gap-1.5 text-xs text-neutral-500">
          <input type="checkbox" checked onChange={() => void run(() => api.setApiLocal(a.name, false))} />
          Calls this Mac or the local network without asking (uncheck to be asked again)
        </label>
      )}
      {a.learned && <LearnedLine l={a.learned} />}
      {a.error && <div className="text-sm text-amber-700 dark:text-amber-400">{a.error}</div>}
      {a.auth !== "none" && (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!key.trim()) return;
            void run(() => api.saveApi({ name: a.name, spec: a.spec, baseUrl: a.baseUrl, auth: { type: a.auth }, key })).then(() => setKey(""));
          }}
        >
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={a.keySet ? "Replace the key" : "API key"}
            aria-label={`${a.name}: API key`}
            className={`${input} w-64`}
          />
          <button type="submit" className={btnSm} disabled={!key.trim()}>
            Save key
          </button>
        </form>
      )}
      {a.operations.length > 0 && (
        <div className="max-h-72 overflow-y-auto">
          <table className="w-full text-sm">
            <tbody>
              {a.operations.map((o) => (
                <tr key={o.id} className="border-t border-neutral-100 align-top dark:border-neutral-800">
                  <td className="py-1 pr-2">
                    <input type="checkbox" checked={o.chosen} onChange={(e) => void toggleOp(o.id, e.target.checked)} aria-label={`Use ${o.id}`} />
                  </td>
                  <td className="whitespace-nowrap py-1 pr-2 font-mono text-xs">
                    {o.method} {o.path}
                  </td>
                  <td className="py-1 pr-2 text-xs text-neutral-600 dark:text-neutral-400">
                    {o.summary || o.id}
                    {o.stale && <span className="ml-1 text-amber-700 dark:text-amber-400">· failed as if the API changed</span>}
                    {a.learned && !o.stale && o.tested && <span className="ml-1 text-neutral-400">· tested {o.tested.slice(0, 10)}</span>}
                  </td>
                  <td className="whitespace-nowrap py-1">
                    <select
                      value={o.policy}
                      aria-label={`${o.id}: approval`}
                      onChange={async (e) => {
                        await api.setToolPolicy(o.tool, e.target.value as ToolPolicy);
                        void qc.invalidateQueries({ queryKey: ["apis"] });
                        void qc.invalidateQueries({ queryKey: ["tools"] });
                      }}
                      className="rounded-md border border-neutral-200 bg-transparent px-1 py-0.5 text-xs dark:border-neutral-700"
                    >
                      {(["auto", "ask", "deny"] as const).map((p) => (
                        <option key={p} value={p}>
                          {POLICY[p]}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ApisTab() {
  const qc = useQueryClient();
  const apis = useQuery<View>({ queryKey: ["apis"], queryFn: api.apis });
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", spec: "", baseUrl: "", auth: "none" as ApiInfo["auth"], authName: "", key: "" });
  const [showFile, setShowFile] = useState(false);
  const add = async () => {
    setError(null);
    try {
      qc.setQueryData(
        ["apis"],
        await api.saveApi({
          name: form.name.trim(),
          spec: form.spec.trim(),
          baseUrl: form.baseUrl.trim() || null,
          auth: { type: form.auth, ...(form.authName.trim() ? { name: form.authName.trim() } : {}) },
          key: form.key || undefined,
        }),
      );
      setForm({ name: "", spec: "", baseUrl: "", auth: "none", authName: "", key: "" });
      void qc.invalidateQueries({ queryKey: ["tools"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-neutral-500">
        Add an API by its OpenAPI 3 description (a URL or a file in ~/.myllama), tick the operations models may call, and switch the API on in the composer's
        Tools menu. Keys are kept in the Keychain. Operations that only read (GET) run by themselves; the others ask you first. With masking on, API calls get
        placeholders, like MCP servers. With web search on, a model can also learn a service's API from its documentation; once you accept it in the memory
        inbox, chats that name the service get its operations.
      </p>
      {(error || apis.data?.error) && <p className="text-sm text-red-600">{error ?? apis.data?.error}</p>}
      <div className="flex flex-col gap-3">
        {(apis.data?.apis ?? []).map((a) => (
          <ApiCard key={a.name} a={a} onError={setError} />
        ))}
      </div>
      <form
        className="flex flex-col gap-2 rounded-xl border border-dashed border-neutral-300 p-3 dark:border-neutral-700"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <div className="text-sm font-medium">Add an API</div>
        <div className="flex flex-wrap gap-2">
          <input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase() })}
            placeholder="name, e.g. weather"
            aria-label="API name"
            className={`${input} w-40`}
          />
          <input
            value={form.spec}
            onChange={(e) => setForm({ ...form, spec: e.target.value })}
            placeholder="OpenAPI spec: https://…/openapi.json or a file"
            aria-label="Spec"
            className={`${input} min-w-0 flex-1`}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            placeholder="Base URL (if the spec doesn't say)"
            aria-label="Base URL"
            className={`${input} min-w-0 flex-1`}
          />
          <select value={form.auth} onChange={(e) => setForm({ ...form, auth: e.target.value as ApiInfo["auth"] })} aria-label="Key" className={input}>
            <option value="none">no key</option>
            <option value="bearer">Bearer token</option>
            <option value="header">key in a header</option>
            <option value="query">key in the URL</option>
          </select>
          {(form.auth === "header" || form.auth === "query") && (
            <input
              value={form.authName}
              onChange={(e) => setForm({ ...form, authName: e.target.value })}
              placeholder={form.auth === "header" ? "X-Api-Key" : "api_key"}
              aria-label="Key name"
              className={`${input} w-32`}
            />
          )}
          {form.auth !== "none" && (
            <input
              type="password"
              value={form.key}
              onChange={(e) => setForm({ ...form, key: e.target.value })}
              placeholder="the key"
              aria-label="Key"
              className={`${input} w-48`}
            />
          )}
          <button type="submit" className={btnPrimarySm} disabled={!form.name.trim() || !form.spec.trim()}>
            Add
          </button>
        </div>
      </form>
      <div>
        <button type="button" className={btnSm} onClick={() => setShowFile((v) => !v)}>
          {showFile ? "Hide apis.yaml" : "Edit apis.yaml"}
        </button>
        {showFile && <FileEditor path="apis.yaml" className="mt-2 h-64" onSaved={() => void qc.invalidateQueries({ queryKey: ["apis"] })} />}
      </div>
    </div>
  );
}
