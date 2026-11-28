// Tools (DESIGN.md §5.5): the composer's Tools menu (which built-in tools the model may call, and how
// each is approved) and the tool-call rows shown in an answer.
import type { ToolCallRecord, ToolInfo, ToolPolicy } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { storage } from "../util.ts";
import { IconChevronRight, IconTool } from "./icons.tsx";

const KEY = "myllama.tools";
const DEFAULT = ["web_search", "web_fetch", "calculator"];

/** The tools selected in the composer (stored per browser). */
export function useToolSelection(): [string[], (names: string[]) => void] {
  const [sel, setSel] = useState<string[]>(() => {
    const s = storage.get(KEY);
    return s === null ? DEFAULT : s.split(",").filter(Boolean);
  });
  return [
    sel,
    (names) => {
      setSel(names);
      storage.set(KEY, names.join(","));
    },
  ];
}

const POLICY_LABEL: Record<ToolPolicy, string> = { auto: "runs", ask: "asks first", deny: "off" };

export function ToolsMenu({ selected, onChange, attachments }: { selected: string[]; onChange: (names: string[]) => void; attachments: boolean }) {
  const qc = useQueryClient();
  const tools = useQuery<ToolInfo[]>({ queryKey: ["tools"], queryFn: api.tools, staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  const list = (tools.data ?? []).filter((t) => t.name !== "read_attachment");
  const active = list.filter((t) => selected.includes(t.name) && !t.unavailable && t.policy !== "deny");
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="Tools the model may use while answering"
        className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm ${
          active.length ? "bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        }`}
      >
        <IconTool size={14} />
        Tools{active.length ? ` · ${active.length}` : ""}
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-30 mb-2 w-80 rounded-xl border border-neutral-200 bg-white p-2 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          <p className="px-1 pb-2 text-xs text-neutral-500">The model decides when to call these. Each call shows in the answer.</p>
          {list.map((t) => (
            <div key={t.name} className="flex items-start gap-2 rounded-lg px-1 py-1.5">
              <input
                type="checkbox"
                className="mt-1"
                disabled={!!t.unavailable}
                checked={selected.includes(t.name) && !t.unavailable}
                onChange={(e) => onChange(e.target.checked ? [...selected, t.name] : selected.filter((n) => n !== t.name))}
                aria-label={t.title}
              />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{t.title}</div>
                <div className="text-xs text-neutral-500">{t.unavailable ?? t.description}</div>
              </div>
              <select
                value={t.policy}
                aria-label={`${t.title}: approval`}
                title="auto: runs right away · ask: you approve each call · off: never"
                onChange={async (e) => {
                  qc.setQueryData(["tools"], await api.setToolPolicy(t.name, e.target.value as ToolPolicy));
                }}
                className="rounded-md border border-neutral-200 bg-transparent px-1 py-0.5 text-xs dark:border-neutral-700"
              >
                {(["auto", "ask", "deny"] as const).map((p) => (
                  <option key={p} value={p}>
                    {POLICY_LABEL[p]}
                  </option>
                ))}
              </select>
            </div>
          ))}
          {attachments && <p className="px-1 pt-1 text-xs text-neutral-500">With files attached, the model can also read more of them (pages that didn't fit).</p>}
        </div>
      )}
    </div>
  );
}

/** One tool call in an answer: what it did, and its result on demand. */
export function ToolCallRow({ call, approvalId, onApprove }: { call: ToolCallRecord; approvalId?: string; onApprove?: (id: string, ok: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const waiting = !!approvalId && call.status === "running";
  const label =
    call.summary ??
    (call.name === "web_search"
      ? `Searching the web for “${String(call.arguments.query ?? "")}”`
      : call.name === "web_fetch"
        ? `Reading ${String(call.arguments.url ?? "")}`
        : call.name === "calculator"
          ? `Calculating ${String(call.arguments.expression ?? "")}`
          : call.name === "read_attachment"
            ? `Reading ${String(call.arguments.name ?? "the attachment")}${call.arguments.pages ? `, pages ${String(call.arguments.pages)}` : ""}`
            : call.name);
  return (
    <div className="mb-2 text-sm">
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} disabled={!call.result} className="flex min-w-0 items-center gap-1.5 text-neutral-500 hover:text-neutral-800 disabled:hover:text-neutral-500 dark:hover:text-neutral-200">
          <IconTool size={13} className="shrink-0" />
          <span className={`truncate ${call.status === "running" && !waiting ? "animate-pulse" : ""} ${call.status === "error" ? "text-red-600" : ""}`}>
            {waiting ? `Wants to: ${label}` : label}
            {call.status === "denied" ? " (declined)" : ""}
          </span>
          {call.result && <IconChevronRight size={12} className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />}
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
      {open && call.result && (
        <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-neutral-50 p-2 font-mono text-xs text-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300">
          {call.result}
        </pre>
      )}
    </div>
  );
}
