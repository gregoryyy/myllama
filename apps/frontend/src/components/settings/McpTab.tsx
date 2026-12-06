// Settings → MCP (DESIGN.md §10): the servers in ~/.myllama/mcp.yaml, whether each is running, its
// tools and their approval, restart, and the file itself (same shape as Claude Desktop's config).
import type { McpServerInfo, McpStatus, ToolPolicy } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api.ts";
import { FileEditor } from "../canvas/FileEditor.tsx";
import { btn, Switch } from "../ui/ui.tsx";
import { ConnectionError } from "@myllama/ui/page";

const POLICY_LABEL: Record<ToolPolicy, string> = { auto: "runs", ask: "asks first", deny: "off" };

const STATUS: Record<McpServerInfo["status"], { label: string; dot: string }> = {
  ready: { label: "running", dot: "bg-green-500" },
  starting: { label: "starting…", dot: "bg-amber-400 animate-pulse" },
  off: { label: "off", dot: "bg-neutral-300 dark:bg-neutral-600" },
  error: { label: "error", dot: "bg-red-500" },
};

export function useMcp() {
  return useQuery<McpStatus>({
    queryKey: ["mcp"],
    queryFn: api.mcp,
    refetchInterval: (q) => (q.state.data?.servers.some((s) => s.status === "starting") ? 1500 : false),
  });
}

export function McpTab() {
  const qc = useQueryClient();
  const mcp = useMcp();
  const [error, setError] = useState<string | null>(null);
  const [showFile, setShowFile] = useState(false);
  const [paste, setPaste] = useState<string | null>(null);
  const run = async (f: () => Promise<McpStatus>) => {
    setError(null);
    try {
      qc.setQueryData(["mcp"], await f());
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const s = mcp.data;

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-neutral-500">
        MCP servers give the models more tools: files, calendars, databases, anything with an MCP server. They're set up in{" "}
        <code className="text-xs">{s?.file ?? "~/.myllama/mcp.yaml"}</code>, in the same shape as Claude Desktop's <code className="text-xs">mcpServers</code>,
        so you can paste a config from there. Turn a server on for a chat in the composer's Tools menu; its tools ask before each call unless you change that
        here.
      </p>
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}
      {s?.error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {s.error} — the servers that were running keep running.
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={() => setPaste((p) => (p === null ? "" : null))}>
          Add from Claude Desktop…
        </button>
        <button type="button" className={btn} onClick={() => setShowFile((v) => !v)}>
          {showFile ? "Hide mcp.yaml" : "Edit mcp.yaml"}
        </button>
        <button type="button" className={btn} onClick={() => void run(api.mcpReload)}>
          Reload
        </button>
      </div>

      {paste !== null && (
        <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
          <label className="text-sm" htmlFor="mcp-paste">
            Paste <code className="text-xs">claude_desktop_config.json</code> or just its <code className="text-xs">mcpServers</code> object:
          </label>
          <textarea
            id="mcp-paste"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            rows={6}
            placeholder={'{ "mcpServers": { "fetch": { "command": "uvx", "args": ["mcp-server-fetch"] } } }'}
            className="rounded-lg border border-neutral-200 bg-white p-2 font-mono text-xs outline-none dark:border-neutral-700 dark:bg-neutral-900"
          />
          <div className="flex gap-2">
            <button
              type="button"
              className={btn}
              disabled={!paste.trim()}
              onClick={async () => {
                setError(null);
                try {
                  const r = await api.mcpAdd(paste);
                  qc.setQueryData(["mcp"], r.status);
                  setPaste(null);
                } catch (err) {
                  setError((err as Error).message);
                }
              }}
            >
              Add
            </button>
            <button type="button" className={btn} onClick={() => setPaste(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {showFile && <FileEditor path="mcp.yaml" className="h-80" onSaved={() => void qc.invalidateQueries({ queryKey: ["mcp"] })} />}

      <div className="flex flex-col gap-3">
        {s && s.servers.length === 0 && <div className="text-sm text-neutral-500">No servers yet. Add one from Claude Desktop, or edit mcp.yaml.</div>}
        {s?.servers.map((sv) => (
          <ServerCard key={sv.name} sv={sv} onRun={run} />
        ))}
      </div>
    </div>
  );
}

function ServerCard({ sv, onRun }: { sv: McpServerInfo; onRun: (f: () => Promise<McpStatus>) => Promise<void> }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const st = STATUS[sv.status];
  const setPolicy = async (names: string[], policy: ToolPolicy) => {
    for (const n of names) await api.setToolPolicy(n, policy);
    void qc.invalidateQueries({ queryKey: ["mcp"] });
    void qc.invalidateQueries({ queryKey: ["tools"] });
  };
  const policies = new Set(sv.tools.map((t) => t.policy));
  const all = policies.size === 1 ? [...policies][0]! : "";
  return (
    <div className="rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{sv.name}</span>
            <span className="flex items-center gap-1 text-xs text-neutral-500">
              <span className={`h-2 w-2 rounded-full ${st.dot}`} />
              {st.label}
              {sv.status === "ready" && ` · ${sv.tools.length} tool${sv.tools.length === 1 ? "" : "s"}`}
              {sv.status === "ready" && !!sv.resources?.length && ` · ${sv.resources.length} resource${sv.resources.length === 1 ? "" : "s"} (@)`}
              {sv.status === "ready" && !!sv.prompts?.length && ` · ${sv.prompts.length} prompt${sv.prompts.length === 1 ? "" : "s"} (/)`}
              {sv.signedIn && " · signed in"}
              {sv.version && ` · ${sv.version}`}
            </span>
          </div>
          <div className="truncate font-mono text-xs text-neutral-500" title={sv.target}>
            {sv.transport === "http" ? "HTTP " : ""}
            {sv.target}
            {sv.sandboxed ? ` · in the sandbox${sv.sandboxed.network ? ", with network" : ", no network"}` : ""}
          </div>
          {sv.error && !sv.signIn && <ConnectionError raw={sv.error} className="mt-1 block text-sm text-red-600 dark:text-red-400" />}
          {sv.signIn && (
            <div className="mt-1 flex items-center gap-2 text-sm">
              <span className="text-neutral-600 dark:text-neutral-400">This server needs you to sign in.</span>
              {/* the provider's page, in a new tab; it sends you back to myllama, which starts the server */}
              <a href={sv.signIn.url} target="_blank" rel="noopener noreferrer" className={`${btn} no-underline`}>
                Sign in ↗
              </a>
            </div>
          )}
        </div>
        {sv.signedIn && (
          <button type="button" className={btn} onClick={() => void onRun(() => api.mcpSignOut(sv.name))}>
            Sign out
          </button>
        )}
        <button type="button" className={btn} disabled={!sv.enabled || sv.status === "starting"} onClick={() => void onRun(() => api.mcpRestart(sv.name))}>
          Restart
        </button>
        <Switch on={sv.enabled} onChange={(v) => void onRun(() => api.mcpSetEnabled(sv.name, v))} label={`${sv.name}: on`} />
      </div>
      {sv.tools.length > 0 && (
        <div className="mt-2">
          <div className="flex items-center gap-2 text-sm">
            <button type="button" className="text-neutral-500 hover:underline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? "Hide tools" : "Show tools"}
            </button>
            <label className="ml-auto flex items-center gap-1 text-xs text-neutral-500">
              All tools
              <select
                value={all}
                onChange={(e) =>
                  void setPolicy(
                    sv.tools.map((t) => t.fullName),
                    e.target.value as ToolPolicy,
                  )
                }
                className="rounded-md border border-neutral-200 bg-transparent px-1 py-0.5 dark:border-neutral-700"
                aria-label={`${sv.name}: approval for all tools`}
              >
                {all === "" && <option value="">mixed</option>}
                {(["auto", "ask", "deny"] as const).map((p) => (
                  <option key={p} value={p}>
                    {POLICY_LABEL[p]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {open && (
            <ul className="mt-1 divide-y divide-neutral-100 text-sm dark:divide-neutral-800">
              {sv.tools.map((t) => (
                <li key={t.fullName} className="flex items-start gap-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-xs">{t.name}</div>
                    <div className="line-clamp-2 text-xs text-neutral-500">{t.description}</div>
                  </div>
                  <select
                    value={t.policy}
                    onChange={(e) => void setPolicy([t.fullName], e.target.value as ToolPolicy)}
                    className="rounded-md border border-neutral-200 bg-transparent px-1 py-0.5 text-xs dark:border-neutral-700"
                    aria-label={`${t.name}: approval`}
                  >
                    {(["auto", "ask", "deny"] as const).map((p) => (
                      <option key={p} value={p}>
                        {POLICY_LABEL[p]}
                      </option>
                    ))}
                  </select>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {sv.stderr.length > 0 && (sv.status === "error" || open) && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-neutral-500">Server log</summary>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-neutral-50 p-2 font-mono dark:bg-neutral-800/60">
            {sv.stderr.join("\n")}
          </pre>
        </details>
      )}
    </div>
  );
}
