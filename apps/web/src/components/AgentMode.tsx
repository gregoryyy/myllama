// Agent mode (DESIGN.md §3.5): per chat, Claude Code or Codex work in a folder with their own tools —
// reading runs, edits and commands ask in the answer (or edits are accepted). The header control
// picks the folder and how much needs approval.
import type { AgentApprovals, AgentSettings } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { IconChevronDown, IconTerminal } from "./icons.tsx";

const btn = "rounded-lg border border-neutral-200 px-2.5 py-1 text-sm hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800";
const btnPrimary = "rounded-lg bg-neutral-900 px-2.5 py-1 text-sm text-white hover:bg-neutral-700 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900";

export const APPROVAL_LABEL: Record<AgentApprovals, string> = {
  ask: "Ask before edits and commands",
  edits: "Accept edits, ask before commands",
};

export function folderName(cwd: string): string {
  return cwd.split("/").filter(Boolean).pop() ?? cwd;
}

export function AgentMenu({
  value,
  onChange,
  supported,
  disabled,
}: {
  value: AgentSettings | null;
  onChange: (v: AgentSettings | null) => Promise<void>;
  /** the chosen model can work as an agent (Claude Code, Codex) */
  supported: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState(value?.cwd ?? "");
  const [approvals, setApprovals] = useState<AgentApprovals>(value?.approvals ?? "ask");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const recent = useQuery({ queryKey: ["agent", "recent"], queryFn: api.agentRecent, enabled: open, staleTime: 30_000 });
  useEffect(() => {
    if (!open) return;
    setPath(value?.cwd ?? "");
    setApprovals(value?.approvals ?? "ask");
    setError(null);
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, value]);

  const save = async (cwd: string) => {
    setError(null);
    setBusy(true);
    try {
      const checked = await api.agentFolder(cwd);
      await onChange({ cwd: checked.cwd, approvals });
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const on = !!value;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={on ? `Agent mode in ${value!.cwd}${supported ? "" : " (needs a Claude subscription or Codex model)"}` : "Agent mode: let Claude Code or Codex work in a folder"}
        className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs disabled:opacity-50 ${
          on
            ? supported
              ? "bg-amber-50 text-amber-800 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-300"
              : "text-neutral-400 line-through hover:bg-neutral-100 dark:hover:bg-neutral-800"
            : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        }`}
      >
        <IconTerminal size={14} />
        <span className="max-w-[10rem] truncate">{on ? folderName(value!.cwd) : "Agent"}</span>
        <IconChevronDown size={12} />
      </button>
      {open && (
        <div className="absolute right-0 top-8 z-30 flex w-[24rem] flex-col gap-2 rounded-xl border border-neutral-200 bg-white p-3 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          <div>
            <div className="font-medium">Agent mode</div>
            <p className="text-xs text-neutral-500">
              Claude (subscription) or Codex works in a folder with its own tools. Claude reads freely and asks you in the answer before edits and commands.
              Codex has no per-command approval: it runs in a sandbox that can only change files in this folder, with no network. The folder's CLAUDE.md /
              AGENTS.md apply.
              {!supported && " Pick a Claude subscription or Codex model to use it."}
            </p>
          </div>
          <div className="flex gap-1.5">
            <input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && path.trim() && void save(path)}
              placeholder="~/code/my-project"
              aria-label="Working folder"
              className="min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-2 py-1 font-mono text-xs outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900"
              autoFocus
            />
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={async () => {
                setError(null);
                try {
                  const r = await api.agentChoose();
                  if (r.cwd) setPath(r.cwd);
                } catch (err) {
                  setError((err as Error).message);
                }
              }}
            >
              Choose…
            </button>
          </div>
          {(recent.data ?? []).filter((r) => r !== path).length > 0 && (
            <div className="flex flex-wrap gap-1">
              {recent.data!
                .filter((r) => r !== path)
                .map((r) => (
                  <button key={r} type="button" title={r} onClick={() => setPath(r)} className="rounded-md bg-neutral-100 px-1.5 py-0.5 font-mono text-xs hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700">
                    {folderName(r)}
                  </button>
                ))}
            </div>
          )}
          <fieldset className="flex flex-col gap-1 text-xs" title="Applies to Claude; Codex works within its sandbox">
            {(Object.keys(APPROVAL_LABEL) as AgentApprovals[]).map((a) => (
              <label key={a} className="flex items-center gap-2">
                <input type="radio" name="agent-approvals" checked={approvals === a} onChange={() => setApprovals(a)} />
                {APPROVAL_LABEL[a]}
              </label>
            ))}
          </fieldset>
          {error && <div className="text-xs text-red-600">{error}</div>}
          <div className="flex gap-2">
            <button type="button" className={btnPrimary} disabled={!path.trim() || busy} onClick={() => void save(path)}>
              {on ? "Save" : "Turn on"}
            </button>
            {on && (
              <button
                type="button"
                className={btn}
                disabled={busy}
                onClick={async () => {
                  await onChange(null);
                  setOpen(false);
                }}
              >
                Turn off
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
