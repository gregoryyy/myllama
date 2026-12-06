// Settings → Other apps (ROAD.md §3 M26): apps that use myllama's models through the OpenAI-compatible
// API. Each has a key (shown once, when it's added) and optionally a project, whose prompt and masking
// its requests get. What each used is counted here and in Stats.
import type { ProjectSummary } from "@myllama/core";
import { request, json } from "@myllama/ui/request";
import { btn, btnPrimarySm, btnSm, input } from "@myllama/ui/ui";
import { formatTokens } from "@myllama/ui/util";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

interface ApiClient {
  id: string;
  name: string;
  projectId: string | null;
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

const base = "/api/ext/openai";
const api = {
  info: () => request<{ baseUrl: string }>(`${base}/info`),
  clients: () => request<ApiClient[]>(`${base}/clients`),
  add: (name: string, projectId: string | null) => request<{ client: ApiClient; key: string }>(`${base}/clients`, json("POST", { name, projectId })),
  setProject: (id: string, projectId: string | null) => request<ApiClient>(`${base}/clients/${id}`, json("PATCH", { projectId })),
  remove: (id: string) => request<void>(`${base}/clients/${id}`, { method: "DELETE" }),
  projects: () => request<ProjectSummary[]>("/api/projects"),
};

function ProjectSelect({
  value,
  onChange,
  projects,
  label,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  projects: ProjectSummary[];
  label: string;
}) {
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} aria-label={label} className={`${input} w-auto py-1 text-xs`}>
      <option value="">No project</option>
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}

export function AppsTab() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ["openai", "info"], queryFn: api.info });
  const list = useQuery({ queryKey: ["openai", "clients"], queryFn: api.clients });
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const [name, setName] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [made, setMade] = useState<{ name: string; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["openai", "clients"] });
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const url = info.data?.baseUrl ?? "http://localhost:7331/v1";
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2 text-sm">
        <p>
          Other apps on this computer (an editor, a script) can use myllama's models through an OpenAI-compatible API at <code>{url}</code>. Each app gets its
          own key. A request runs on the model it names (an id from <code>{url}/models</code>, like <code>ollama:llama3.2:3b</code>), with the app's project's
          prompt and masking, and the budgets in Stats. <code>project/&lt;id&gt;/&lt;model&gt;</code> picks another project for one request.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-medium">Add an app</h2>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            void act(async () => {
              const r = await api.add(name.trim(), project);
              setMade({ name: r.client.name, key: r.key });
              setName("");
            });
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Zed" aria-label="App name" className={`${input} w-56`} />
          <ProjectSelect value={project} onChange={setProject} projects={projects.data ?? []} label="Project for the new app" />
          <button type="submit" className={btnPrimarySm} disabled={!name.trim()}>
            Add
          </button>
        </form>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {made && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/30">
            <p className="mb-1 font-medium">The key for {made.name}, shown only now:</p>
            <div className="flex items-center gap-2">
              <code className="break-all rounded bg-white px-1.5 py-0.5 dark:bg-neutral-900">{made.key}</code>
              <button type="button" className={btnSm} onClick={() => void navigator.clipboard.writeText(made.key)}>
                Copy
              </button>
            </div>
            <p className="mt-2 text-xs text-neutral-600 dark:text-neutral-400">
              In the app, set the OpenAI base URL to <code>{url}</code> and the API key to this key.
            </p>
            <button type="button" className={`${btn} mt-2 text-xs`} onClick={() => setMade(null)}>
              Done, I've copied it
            </button>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-medium">Apps</h2>
        {!list.data?.length ? (
          <p className="text-sm text-neutral-500">No apps yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-neutral-500">
                <th className="pb-1 pr-3 font-normal">App</th>
                <th className="pb-1 pr-3 font-normal">Project</th>
                <th className="pb-1 pr-3 font-normal">Used</th>
                <th className="pb-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {list.data.map((a) => (
                <tr key={a.id} className="border-t border-neutral-100 align-top dark:border-neutral-800">
                  <td className="py-2 pr-3">
                    <div className="font-medium">{a.name}</div>
                    <div className="font-mono text-xs text-neutral-500">mlk-…{a.hint}</div>
                  </td>
                  <td className="py-2 pr-3">
                    <ProjectSelect
                      value={a.projectId}
                      onChange={(v) => void act(() => api.setProject(a.id, v))}
                      projects={projects.data ?? []}
                      label={`Project for ${a.name}`}
                    />
                  </td>
                  <td className="py-2 pr-3 text-xs text-neutral-600 dark:text-neutral-400">
                    {a.requests ? `${a.requests} request${a.requests === 1 ? "" : "s"} · ${formatTokens(a.inputTokens + a.outputTokens)} tokens` : "not yet"}
                    {a.lastUsedAt && <div className="text-neutral-400">last {new Date(a.lastUsedAt).toLocaleString()}</div>}
                  </td>
                  <td className="py-2 text-right">
                    <button
                      type="button"
                      className="text-xs text-neutral-400 hover:text-red-600"
                      onClick={() => void act(() => api.remove(a.id))}
                      title="Its key stops working at once"
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
