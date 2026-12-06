// Tools (DESIGN.md §2.3, §10): one menu in the composer for everything the model can draw on while
// answering — web search, the library, the calculator — and how each tool call is approved. The
// tool-call rows shown in an answer live here too.
import type { McpStatus, RetrievalMode, ToolCallRecord, ToolInfo, ToolPolicy } from "@myllama/core";

/** What the menu needs of an API from the apis extension (its own types stay in the extension). */
interface ApiEntry {
  name: string;
  title: string;
  enabled: boolean;
  keySet: boolean;
  status: "ready" | "error" | "off" | "loading";
  error?: string;
  operations: Array<{ id: string; chosen: boolean }>;
}
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { useDismiss } from "../../hooks/useDismiss.ts";
import { storage } from "../../util.ts";
import { IconChevronRight, IconTool } from "../ui/icons.tsx";
import { Switch } from "../ui/ui.tsx";
import { request } from "@myllama/ui/request";
import { extensionOn } from "../../extensions.ts";

const KEY = "myllama.tools";

/** The tools switched on in the composer (stored per browser). Web search and the library have their own switches. */
export function useToolSelection(): [string[], (names: string[]) => void] {
  const [sel, setSel] = useState<string[]>(() => {
    const s = storage.get(KEY);
    return s === null ? ["calculator"] : s.split(",").filter(Boolean);
  });
  return [
    sel,
    (names) => {
      setSel(names);
      storage.set(KEY, names.join(","));
    },
  ];
}

/** native: the provider's own search tool · model: the model calls web_search/web_fetch · first: myllama searches before answering */
export type WebHow = "native" | "model" | "first";

const POLICY_LABEL: Record<ToolPolicy, string> = { auto: "runs", ask: "asks first", deny: "off" };
const DOC_MODE: Record<RetrievalMode, string> = { eager: "whole", hybrid: "small whole, large in parts", lazy: "in parts, by handle" };

interface Props {
  web: {
    on: boolean;
    onChange: (v: boolean) => void;
    /** what will be used for the current model (null: no way to search) */
    how: WebHow | null;
    onHow: (h: WebHow) => void;
    modes: WebHow[];
    nativeLabel: string | null;
    provider: string | null;
  };
  library: { on: boolean; onChange: (v: boolean) => void; ready: boolean; byTool: boolean; folders?: string[]; onFolders?: (folders: string[]) => void };
  /** how documents reach the model (M21); absent for a chat not saved yet */
  documents?: { mode: RetrievalMode; own: RetrievalMode | null; onChange: (m: RetrievalMode | null) => void; byTool: boolean };
  calculator: { on: boolean; onChange: (v: boolean) => void; available: boolean };
  /** MCP servers switched on (by name) */
  mcp: { on: string[]; onChange: (names: string[]) => void; available: boolean };
  /** APIs switched on (by name, apis.yaml) */
  apis?: { on: string[]; onChange: (names: string[]) => void; available: boolean };
  attachments: boolean;
}

function Row({ title, detail, children, control }: { title: string; detail: ReactNode; children?: ReactNode; control: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-lg px-1 py-2">
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        <div className="text-xs text-neutral-500">{detail}</div>
        {children}
      </div>
      {control}
    </div>
  );
}

function PolicySelect({ tools, names, title }: { tools: ToolInfo[]; names: string[]; title: string }) {
  const qc = useQueryClient();
  const policy = tools.find((t) => t.name === names[0])?.policy ?? "auto";
  return (
    <label className="mt-1 flex items-center gap-1 text-xs text-neutral-500">
      Each call
      <select
        value={policy}
        aria-label={`${title}: approval`}
        onChange={async (e) => {
          let latest: ToolInfo[] = tools;
          for (const n of names) latest = await api.setToolPolicy(n, e.target.value as ToolPolicy);
          qc.setQueryData(["tools"], latest);
        }}
        className="rounded-md border border-neutral-200 bg-transparent px-1 py-0.5 dark:border-neutral-700"
      >
        {(["auto", "ask", "deny"] as const).map((p) => (
          <option key={p} value={p}>
            {POLICY_LABEL[p]}
          </option>
        ))}
      </select>
    </label>
  );
}

export function ToolsMenu({ web, library, calculator, mcp, apis, attachments, documents }: Props) {
  const tools = useQuery<ToolInfo[]>({ queryKey: ["tools"], queryFn: api.tools, staleTime: 60_000 });
  const servers = useQuery<McpStatus>({ queryKey: ["mcp"], queryFn: api.mcp, staleTime: 30_000 });
  const mcpServers = (servers.data?.servers ?? []).filter((s) => s.enabled);
  // API tools come from their extension (M34): asked only while it's on
  const apiList = useQuery({
    queryKey: ["apis"],
    queryFn: () => request<{ apis: ApiEntry[] }>("/api/ext/apis"),
    staleTime: 30_000,
    enabled: extensionOn("apis"),
  });
  const apisShown = (apiList.data?.apis ?? []).filter((a) => a.enabled);
  const apisActive = apis?.available ? apisShown.filter((a) => a.status === "ready" && apis.on.includes(a.name)).map((a) => a.name) : [];
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false), { escape: true });

  const webActive = web.on && !!web.how;
  const libActive = library.on && library.ready;
  const calcActive = calculator.on && calculator.available;
  const mcpActive = mcp.available ? mcpServers.filter((s) => s.status === "ready" && mcp.on.includes(s.name)).map((s) => s.name) : [];
  const active = [webActive && "Web", libActive && "Library", calcActive && "Calculator", ...mcpActive, ...apisActive].filter(Boolean) as string[];
  const provider = searchProviderName(web.provider);
  const howLabel: Record<WebHow, string> = {
    native: `${web.nativeLabel ?? "the model's own search"}`,
    model: `the model searches with ${provider}`,
    first: `search with ${provider} first, then answer`,
  };
  // the same choices as a sentence, under the switch
  const howSentence: Record<WebHow, string> = {
    native: `The model searches with ${web.nativeLabel ?? "its provider's own search"}.`,
    model: `The model searches with ${provider} when it needs to.`,
    first: `myllama searches with ${provider} first, then the model answers.`,
  };
  const list = tools.data ?? [];

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={active.length ? `On: ${active.join(", ")}` : "Web search, library and other tools"}
        className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm ${
          active.length ? "bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        }`}
      >
        <IconTool size={14} />
        Tools
        {active.length > 0 && (
          <span className="ml-0.5 rounded-full bg-blue-100 px-1.5 text-xs tabular-nums dark:bg-blue-900/60" role="img" aria-label={`${active.length} on`}>
            {active.length}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-30 mb-2 w-[22rem] rounded-xl border border-neutral-200 bg-white p-2 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          <Row
            title="Web search"
            detail={web.how ? howSentence[web.how] : "No search provider is set up (Settings → Search)."}
            control={<Switch className="mt-0.5" on={webActive} onChange={web.onChange} disabled={!web.how} label="Web search" />}
          >
            {web.on && web.modes.length > 1 && (
              <select
                value={web.how ?? ""}
                onChange={(e) => web.onHow(e.target.value as WebHow)}
                aria-label="How to search"
                className="mt-1 w-full rounded-md border border-neutral-200 bg-transparent px-1.5 py-1 text-xs dark:border-neutral-700"
              >
                {web.modes.map((m) => (
                  <option key={m} value={m}>
                    {howLabel[m][0]!.toUpperCase() + howLabel[m].slice(1)}
                  </option>
                ))}
              </select>
            )}
            {web.on && web.how === "model" && <PolicySelect tools={list} names={["web_search", "web_fetch"]} title="Web search" />}
          </Row>
          <Row
            title="Library"
            detail={
              library.ready ? (
                library.byTool ? (
                  "The model searches your indexed folders and cites file and page."
                ) : (
                  "The best passages from your indexed folders go with your message, cited by file and page."
                )
              ) : (
                <>
                  Nothing indexed yet.{" "}
                  <button type="button" className="underline" onClick={() => navigate("/library")}>
                    Add folders
                  </button>
                </>
              )
            }
            control={<Switch className="mt-0.5" on={libActive} onChange={library.onChange} disabled={!library.ready} label="Library" />}
          >
            {libActive && library.onFolders && <FolderScope chosen={library.folders ?? []} onChange={library.onFolders} />}
            {libActive && library.byTool && <PolicySelect tools={list} names={["library_search"]} title="Library" />}
          </Row>
          {documents?.byTool && (
            <Row
              title="Documents"
              detail={
                documents.mode === "eager"
                  ? "Pinned documents and attachments go into the prompt whole."
                  : documents.mode === "lazy"
                    ? "The model gets their names and sizes, and reads only the parts it needs."
                    : "Small documents go in whole; large ones are read in parts."
              }
              control={
                <select
                  value={documents.own ?? ""}
                  aria-label="How documents reach the model"
                  onChange={(e) => documents.onChange((e.target.value || null) as RetrievalMode | null)}
                  className="mt-0.5 rounded-md border border-neutral-200 bg-transparent px-1 py-0.5 text-xs dark:border-neutral-700"
                >
                  <option value="">Default ({DOC_MODE[documents.mode]})</option>
                  <option value="eager">{DOC_MODE.eager}</option>
                  <option value="hybrid">{DOC_MODE.hybrid}</option>
                  <option value="lazy">{DOC_MODE.lazy}</option>
                </select>
              }
            />
          )}
          {calculator.available && (
            <Row
              title="Calculator"
              detail="Exact arithmetic instead of mental math."
              control={<Switch className="mt-0.5" on={calcActive} onChange={calculator.onChange} label="Calculator" />}
            >
              {calcActive && <PolicySelect tools={list} names={["calculator"]} title="Calculator" />}
            </Row>
          )}
          {mcp.available && mcpServers.length > 0 && (
            <div className="mt-1 border-t border-neutral-100 pt-1 dark:border-neutral-800">
              <div className="px-1 pt-1 text-xs font-medium text-neutral-500">MCP servers</div>
              {mcpServers.map((s) => (
                <Row
                  key={s.name}
                  title={s.name}
                  detail={
                    s.status === "ready"
                      ? `${s.tools.length} tool${s.tools.length === 1 ? "" : "s"}: ${s.tools
                          .slice(0, 4)
                          .map((t) => t.name)
                          .join(", ")}${s.tools.length > 4 ? "…" : ""}`
                      : s.status === "starting"
                        ? "Starting…"
                        : (s.error ?? "Not running")
                  }
                  control={
                    <Switch
                      on={mcpActive.includes(s.name)}
                      disabled={s.status !== "ready"}
                      onChange={(v) => mcp.onChange(v ? [...mcp.on.filter((n) => n !== s.name), s.name] : mcp.on.filter((n) => n !== s.name))}
                      label={s.name}
                    />
                  }
                />
              ))}
              <button type="button" className="px-1 text-xs text-neutral-500 underline" onClick={() => navigate("/settings/mcp")}>
                Approval and servers
              </button>
            </div>
          )}
          {apis?.available && apisShown.length > 0 && (
            <div className="mt-1 border-t border-neutral-100 pt-1 dark:border-neutral-800">
              <div className="px-1 pt-1 text-xs font-medium text-neutral-500">APIs</div>
              {apisShown.map((a) => {
                const ops = a.operations.filter((o) => o.chosen);
                return (
                  <Row
                    key={a.name}
                    title={a.title === a.name ? a.name : `${a.name} · ${a.title}`}
                    detail={
                      a.status === "ready"
                        ? `${ops.length} operation${ops.length === 1 ? "" : "s"}: ${ops
                            .slice(0, 3)
                            .map((o) => o.id)
                            .join(", ")}${ops.length > 3 ? "…" : ""}${a.keySet ? "" : " · no key yet"}`
                        : a.status === "loading"
                          ? "Loading the spec…"
                          : (a.error ?? "Off")
                    }
                    control={
                      <Switch
                        on={apisActive.includes(a.name)}
                        disabled={a.status !== "ready"}
                        onChange={(v) => apis.onChange(v ? [...apis.on.filter((n) => n !== a.name), a.name] : apis.on.filter((n) => n !== a.name))}
                        label={a.name}
                      />
                    }
                  />
                );
              })}
              <button type="button" className="px-1 text-xs text-neutral-500 underline" onClick={() => navigate("/settings/apis")}>
                Operations and keys
              </button>
            </div>
          )}
          {attachments && (
            <p className="px-1 pt-1 text-xs text-neutral-500">With files attached, the model can also read pages that didn't fit into the message.</p>
          )}
        </div>
      )}
    </div>
  );
}

/** What an agent's own tool call will do: the command, or the edit as removed/added lines. */
function AgentDetails({ call }: { call: ToolCallRecord }) {
  const a = call.arguments;
  const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : "");
  const lines = (text: string, sign: "-" | "+") =>
    text
      .split("\n")
      .slice(0, 80)
      .map((l, i) => (
        <div
          key={`${sign}${i}`}
          className={
            sign === "-" ? "bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-300" : "bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-300"
          }
        >
          {sign} {l}
        </div>
      ));
  const box = "mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-neutral-200 p-2 font-mono text-xs dark:border-neutral-700";
  const file = str("file_path") || str("notebook_path");
  if (call.name === "Bash") return <pre className={box}>$ {str("command")}</pre>;
  if (call.name === "Edit")
    return (
      <div className={box}>
        <div className="mb-1 text-neutral-500">{file}</div>
        {lines(str("old_string"), "-")}
        {lines(str("new_string"), "+")}
      </div>
    );
  if (call.name === "MultiEdit" && Array.isArray(a.edits))
    return (
      <div className={box}>
        <div className="mb-1 text-neutral-500">{file}</div>
        {(a.edits as Array<{ old_string?: string; new_string?: string }>).map((e, i) => (
          <div key={i} className="mb-1">
            {lines(e.old_string ?? "", "-")}
            {lines(e.new_string ?? "", "+")}
          </div>
        ))}
      </div>
    );
  if (call.name === "Write")
    return (
      <div className={box}>
        <div className="mb-1 text-neutral-500">{file} (whole file)</div>
        {lines(str("content"), "+")}
      </div>
    );
  return null;
}

const AGENT_DETAIL = new Set(["Bash", "Edit", "MultiEdit", "Write"]);

/** A key a tool asks for (M46): saved to the Keychain by the server; the model never sees it. */
function KeyField({ secret, onDone }: { secret: { label: string; url?: string | null }; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState("");
  return (
    <form
      className="mt-1 flex flex-wrap items-center gap-2 rounded-lg border border-neutral-200 p-2 text-xs dark:border-neutral-700"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onDone(value.trim());
      }}
    >
      <span className="w-full text-neutral-600 dark:text-neutral-400">
        Paste {secret.label}. It goes to the Keychain; the model doesn't see it.
        {secret.url && (
          <>
            {" "}
            <a href={secret.url} target="_blank" rel="noreferrer" className="underline">
              Get a key
            </a>
          </>
        )}
      </span>
      <input
        type="password"
        autoComplete="off"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-label="API key"
        className="min-w-0 flex-1 rounded-md border border-neutral-200 bg-transparent px-2 py-1 font-mono dark:border-neutral-700"
      />
      <button
        type="submit"
        disabled={!value.trim()}
        className="rounded-md bg-neutral-900 px-2 py-1 text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
      >
        Save key
      </button>
      <button type="button" onClick={() => onDone(null)} className="rounded-md border border-neutral-200 px-2 py-1 dark:border-neutral-700">
        Skip
      </button>
    </form>
  );
}

/** One tool call in an answer: what it did, and its result on demand. */
export function ToolCallRow({
  call,
  approvalId,
  remember,
  secret,
  onApprove,
}: {
  call: ToolCallRecord;
  approvalId?: string;
  /** a second yes is offered: "Allow for this chat" (an MCP server asking for a model answer, M32), or the label given ("Always for this API", M28) */
  remember?: boolean | string;
  /** a key is asked for (M46): a field instead of Allow */
  secret?: { label: string; url?: string | null };
  onApprove?: (id: string, ok: boolean, remember?: boolean, value?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const waiting = !!approvalId && call.status === "running";
  const sampling = call.name === "mcp_sampling";
  const details = AGENT_DETAIL.has(call.name);
  const label =
    call.summary ??
    (call.name === "web_search"
      ? `Searching the web for “${String(call.arguments.query ?? "")}”`
      : call.name === "web_fetch"
        ? `Reading ${String(call.arguments.url ?? "")}`
        : call.name === "library_search"
          ? `Searching the library for “${String(call.arguments.query ?? "")}”`
          : call.name === "load_skill"
            ? `Loading the skill “${String(call.arguments.name ?? "")}”`
            : call.name === "read_skill_file"
              ? `Reading ${String(call.arguments.path ?? "")} from the skill “${String(call.arguments.skill ?? "")}”`
              : call.name === "calculator"
                ? `Calculating ${String(call.arguments.expression ?? "")}`
                : call.name === "read_attachment"
                  ? `Reading ${String(call.arguments.name ?? "the attachment")}${call.arguments.pages ? `, pages ${String(call.arguments.pages)}` : ""}`
                  : call.name.startsWith("mcp__")
                    ? call.name.slice(5).replace("__", " · ")
                    : call.name);
  return (
    <div className="mb-2 text-sm">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          disabled={!call.result && !details && !sampling}
          className="flex min-w-0 items-center gap-1.5 text-neutral-500 hover:text-neutral-800 disabled:hover:text-neutral-500 dark:hover:text-neutral-200"
        >
          <IconTool size={13} className="shrink-0" />
          <span className={`truncate ${call.status === "running" && !waiting ? "animate-pulse" : ""} ${call.status === "error" ? "text-red-600" : ""}`}>
            {waiting ? `Wants to: ${label}` : label}
            {call.status === "denied" ? (call.blocked || call.summary?.includes("blocked by a rule") ? " (blocked)" : " (declined)") : ""}
          </span>
          {(call.result || details) && <IconChevronRight size={12} className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />}
        </button>
        {waiting && onApprove && !secret && (
          <span className="flex shrink-0 gap-1">
            <button
              type="button"
              onClick={() => onApprove(approvalId!, true)}
              className="rounded-md bg-neutral-900 px-2 py-0.5 text-xs text-white dark:bg-neutral-100 dark:text-neutral-900"
            >
              Allow
            </button>
            {remember && (
              <button
                type="button"
                onClick={() => onApprove(approvalId!, true, true)}
                className="rounded-md border border-neutral-200 px-2 py-0.5 text-xs dark:border-neutral-700"
              >
                {typeof remember === "string" ? remember : "Allow for this chat"}
              </button>
            )}
            <button
              type="button"
              onClick={() => onApprove(approvalId!, false)}
              className="rounded-md border border-neutral-200 px-2 py-0.5 text-xs dark:border-neutral-700"
            >
              Deny
            </button>
          </span>
        )}
      </div>
      {waiting && onApprove && secret && <KeyField secret={secret} onDone={(value) => onApprove(approvalId!, value !== null, false, value ?? undefined)} />}
      {sampling && (open || waiting) && (
        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-neutral-50 p-2 font-mono text-xs text-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300">
          {String(call.arguments.prompt ?? "")}
        </pre>
      )}
      {details && (open || waiting) && <AgentDetails call={call} />}
      {open && call.result && (
        <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-neutral-50 p-2 font-mono text-xs text-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300">
          {call.result}
        </pre>
      )}
      {call.files?.map((f) => (
        <ToolFile key={f.sha} file={f} />
      ))}
    </div>
  );
}

/** A file a tool made (M25): a sound plays here; anything else is a download. */
function ToolFile({ file }: { file: NonNullable<ToolCallRecord["files"]>[number] }) {
  const src = `/api/uploads/${file.sha}/raw`;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2">
      {/* biome-ignore lint/a11y/useMediaCaption: the user's own recording; there are no captions to show */}
      {file.kind === "audio" && <audio controls preload="metadata" src={src} className="h-9 max-w-full" aria-label={file.name} />}
      <a href={src} download={file.name} className="text-xs text-neutral-500 underline hover:text-neutral-800 dark:hover:text-neutral-200">
        {file.name}
      </a>
    </div>
  );
}

const SEARCH_PROVIDER_NAMES: Record<string, string> = {
  searxng: "SearXNG",
  brave: "Brave",
  tavily: "Tavily",
  duckduckgo: "DuckDuckGo",
  wikipedia: "Wikipedia",
};

/** A search provider's name as written ("duckduckgo" → "DuckDuckGo"). */
function searchProviderName(id: string | null | undefined): string {
  if (!id) return "your search provider";
  return SEARCH_PROVIDER_NAMES[id.toLowerCase()] ?? id;
}

/** Which library folders a chat searches (M31): all, or the ones ticked (a folder includes its subfolders). */
export function FolderScope({ chosen, onChange }: { chosen: string[]; onChange: (folders: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const folders = useQuery({ queryKey: ["libraryFolders"], queryFn: api.libraryFolders, enabled: open });
  const set = new Set(chosen);
  const name = (p: string) => p.split("/").filter(Boolean).pop() ?? p;
  const toggle = (p: string) => onChange(set.has(p) ? chosen.filter((x) => x !== p) : [...chosen.filter((x) => !x.startsWith(`${p}/`)), p]);
  return (
    <div className="mt-1 text-xs">
      <button type="button" onClick={() => setOpen((o) => !o)} className="text-neutral-500 underline decoration-dotted" aria-expanded={open}>
        {chosen.length ? `Only ${chosen.map(name).join(", ")}` : "All folders"}
      </button>
      {open && (
        <div className="mt-1 max-h-48 overflow-y-auto rounded-md border border-neutral-200 p-1 dark:border-neutral-700">
          {chosen.length > 0 && (
            <button type="button" className="mb-1 px-1 text-neutral-500 underline" onClick={() => onChange([])}>
              Search all folders
            </button>
          )}
          {(folders.data ?? []).map((f) => {
            const inside = chosen.some((c) => f.path.startsWith(`${c}/`));
            return (
              <label
                key={f.path}
                className="flex items-center gap-1.5 py-0.5"
                style={{ paddingLeft: `${f.rel ? f.rel.split("/").length * 12 : 0}px` }}
                title={f.path}
              >
                <input type="checkbox" checked={set.has(f.path) || inside} disabled={inside} onChange={() => toggle(f.path)} />
                <span className="truncate">{f.rel ? name(f.rel) : name(f.path)}</span>
                <span className="text-neutral-400">{f.files}</span>
              </label>
            );
          })}
          {folders.data && !folders.data.length && <p className="px-1 text-neutral-500">No folders indexed yet.</p>}
        </div>
      )}
    </div>
  );
}
