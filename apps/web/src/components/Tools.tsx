// Tools (DESIGN.md §4.3, §5.5): one menu in the composer for everything the model can draw on while
// answering — web search, the library, the calculator — and how each tool call is approved. The
// tool-call rows shown in an answer live here too.
import type { McpStatus, ToolCallRecord, ToolInfo, ToolPolicy } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { navigate } from "../router.ts";
import { storage } from "../util.ts";
import { IconChevronRight, IconTool } from "./icons.tsx";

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
  library: { on: boolean; onChange: (v: boolean) => void; ready: boolean; byTool: boolean };
  calculator: { on: boolean; onChange: (v: boolean) => void; available: boolean };
  /** MCP servers switched on (by name) */
  mcp: { on: string[]; onChange: (names: string[]) => void; available: boolean };
  attachments: boolean;
}

function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${on ? "bg-neutral-900 dark:bg-neutral-100" : "bg-neutral-300 dark:bg-neutral-600"}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all dark:bg-neutral-900 ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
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

export function ToolsMenu({ web, library, calculator, mcp, attachments }: Props) {
  const tools = useQuery<ToolInfo[]>({ queryKey: ["tools"], queryFn: api.tools, staleTime: 60_000 });
  const servers = useQuery<McpStatus>({ queryKey: ["mcp"], queryFn: api.mcp, staleTime: 30_000 });
  const mcpServers = (servers.data?.servers ?? []).filter((s) => s.enabled);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const webActive = web.on && !!web.how;
  const libActive = library.on && library.ready;
  const calcActive = calculator.on && calculator.available;
  const mcpActive = mcp.available ? mcpServers.filter((s) => s.status === "ready" && mcp.on.includes(s.name)).map((s) => s.name) : [];
  const active = [webActive && "Web", libActive && "Library", calcActive && "Calculator", ...mcpActive].filter(Boolean) as string[];
  const howLabel: Record<WebHow, string> = {
    native: `${web.nativeLabel ?? "the model's own search"}`,
    model: `the model searches with ${web.provider ?? "your search provider"}`,
    first: `search with ${web.provider ?? "your search provider"} first, then answer`,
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
        {active.length === 1 ? active[0] : active.length ? `Tools · ${active.length}` : "Tools"}
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-30 mb-2 w-[22rem] rounded-xl border border-neutral-200 bg-white p-2 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          <Row
            title="Web search"
            detail={web.how ? `Using ${howLabel[web.how]}.` : "No search provider is set up (Settings → Search)."}
            control={<Switch on={webActive} onChange={web.onChange} disabled={!web.how} label="Web search" />}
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
            control={<Switch on={libActive} onChange={library.onChange} disabled={!library.ready} label="Library" />}
          >
            {libActive && library.byTool && <PolicySelect tools={list} names={["library_search"]} title="Library" />}
          </Row>
          {calculator.available && (
            <Row title="Calculator" detail="Exact arithmetic instead of mental math." control={<Switch on={calcActive} onChange={calculator.onChange} label="Calculator" />}>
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
                      ? `${s.tools.length} tool${s.tools.length === 1 ? "" : "s"}: ${s.tools.slice(0, 4).map((t) => t.name).join(", ")}${s.tools.length > 4 ? "…" : ""}`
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
          {attachments && <p className="px-1 pt-1 text-xs text-neutral-500">With files attached, the model can also read pages that didn't fit into the message.</p>}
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
    text.split("\n").slice(0, 80).map((l, i) => (
      <div key={`${sign}${i}`} className={sign === "-" ? "bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-300" : "bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-300"}>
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

/** One tool call in an answer: what it did, and its result on demand. */
export function ToolCallRow({ call, approvalId, onApprove }: { call: ToolCallRecord; approvalId?: string; onApprove?: (id: string, ok: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const waiting = !!approvalId && call.status === "running";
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
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} disabled={!call.result && !details} className="flex min-w-0 items-center gap-1.5 text-neutral-500 hover:text-neutral-800 disabled:hover:text-neutral-500 dark:hover:text-neutral-200">
          <IconTool size={13} className="shrink-0" />
          <span className={`truncate ${call.status === "running" && !waiting ? "animate-pulse" : ""} ${call.status === "error" ? "text-red-600" : ""}`}>
            {waiting ? `Wants to: ${label}` : label}
            {call.status === "denied" ? " (declined)" : ""}
          </span>
          {(call.result || details) && <IconChevronRight size={12} className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />}
        </button>
        {waiting && onApprove && (
          <span className="flex shrink-0 gap-1">
            <button type="button" onClick={() => onApprove(approvalId!, true)} className="rounded-md bg-neutral-900 px-2 py-0.5 text-xs text-white dark:bg-neutral-100 dark:text-neutral-900">
              Allow
            </button>
            <button type="button" onClick={() => onApprove(approvalId!, false)} className="rounded-md border border-neutral-200 px-2 py-0.5 text-xs dark:border-neutral-700">
              Deny
            </button>
          </span>
        )}
      </div>
      {details && (open || waiting) && <AgentDetails call={call} />}
      {open && call.result && (
        <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-neutral-50 p-2 font-mono text-xs text-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300">
          {call.result}
        </pre>
      )}
    </div>
  );
}
