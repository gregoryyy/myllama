// The workspace pane (ROAD.md §3 M22): beside an agent chat, the working folder's files (click one
// to read it), the commands the agent ran with their output, and a box to run your own commands there.
import type { MessageNode, ToolCallRecord } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api } from "../../api.ts";
import { IconChevronDown, IconChevronRight, IconX } from "../ui/icons.tsx";

interface Tree {
  dirs: Map<string, Tree>;
  files: string[];
}

function buildTree(paths: string[]): Tree {
  const root: Tree = { dirs: new Map(), files: [] };
  for (const p of paths) {
    const parts = p.split("/");
    let t = root;
    for (const d of parts.slice(0, -1)) {
      if (!t.dirs.has(d)) t.dirs.set(d, { dirs: new Map(), files: [] });
      t = t.dirs.get(d)!;
    }
    t.files.push(p);
  }
  return root;
}

function TreeView({
  tree,
  depth,
  open,
  onToggle,
  onOpen,
  selected,
  prefix,
}: {
  tree: Tree;
  depth: number;
  open: Set<string>;
  onToggle: (d: string) => void;
  onOpen: (p: string) => void;
  selected: string | null;
  prefix: string;
}) {
  return (
    <>
      {[...tree.dirs.entries()].map(([name, sub]) => {
        const key = `${prefix}${name}/`;
        const isOpen = open.has(key);
        return (
          <div key={key}>
            <button
              type="button"
              onClick={() => onToggle(key)}
              className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800"
              style={{ paddingLeft: depth * 12 + 4 }}
            >
              {isOpen ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
              <span className="truncate">{name}</span>
            </button>
            {isOpen && <TreeView tree={sub} depth={depth + 1} open={open} onToggle={onToggle} onOpen={onOpen} selected={selected} prefix={key} />}
          </div>
        );
      })}
      {tree.files.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => onOpen(p)}
          className={`block w-full truncate rounded px-1 py-0.5 text-left ${selected === p ? "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" : "hover:bg-neutral-100 dark:hover:bg-neutral-800"}`}
          style={{ paddingLeft: depth * 12 + 20 }}
          title={p}
        >
          {p.split("/").pop()}
        </button>
      ))}
    </>
  );
}

const COMMAND_TOOLS = new Set(["run_command", "Bash"]);

/** The agent's commands in this chat, newest last. */
function agentCommands(nodes: MessageNode[]): ToolCallRecord[] {
  return nodes.flatMap((n) => n.content.flatMap((p) => (p.type === "tool_call" && COMMAND_TOOLS.has(p.call.name) ? [p.call] : [])));
}

export function WorkspacePane({ conversationId, nodes, onClose }: { conversationId: string; nodes: MessageNode[]; onClose: () => void }) {
  const files = useQuery({ queryKey: ["workspace", conversationId], queryFn: () => api.workspaceFiles(conversationId), refetchInterval: 10_000 });
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const file = useQuery({
    queryKey: ["workspace", conversationId, "file", selected],
    queryFn: () => api.workspaceFile(conversationId, selected!),
    enabled: !!selected,
  });
  const [tab, setTab] = useState<"files" | "commands">("files");
  const [command, setCommand] = useState("");
  const [log, setLog] = useState<Array<{ command: string; output: string; code: number | null; timedOut: boolean; mine: true }>>([]);
  const [running, setRunning] = useState(false);
  const tree = useMemo(() => buildTree(files.data?.files ?? []), [files.data]);
  const agentRuns = agentCommands(nodes);

  const run = async () => {
    const c = command.trim();
    if (!c) return;
    setRunning(true);
    try {
      const r = await api.workspaceRun(conversationId, c);
      setLog((l) => [...l, { ...r, mine: true }]);
      setCommand("");
      void files.refetch();
    } catch (err) {
      setLog((l) => [...l, { command: c, output: (err as Error).message, code: null, timedOut: false, mine: true }]);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col text-sm">
      <div className="flex items-center gap-2 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
        <span className="truncate font-mono text-xs text-neutral-500" title={files.data?.cwd}>
          {files.data?.cwd ?? "…"}
        </span>
        <span className="flex-1" />
        {(["files", "commands"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`rounded-md px-2 py-0.5 text-xs ${tab === t ? "bg-neutral-200 dark:bg-neutral-800" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-900"}`}
          >
            {t === "files" ? `Files${files.data ? ` (${files.data.files.length})` : ""}` : `Commands (${agentRuns.length + log.length})`}
          </button>
        ))}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the workspace"
          className="rounded p-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        >
          <IconX size={14} />
        </button>
      </div>
      {tab === "files" ? (
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="overflow-y-auto border-b border-neutral-200 p-2 text-xs dark:border-neutral-800">
            {files.isError ? (
              <p className="text-red-600">{(files.error as Error).message}</p>
            ) : (
              <TreeView
                tree={tree}
                depth={0}
                open={open}
                onToggle={(d) =>
                  setOpen((o) => {
                    const n = new Set(o);
                    if (n.has(d)) n.delete(d);
                    else n.add(d);
                    return n;
                  })
                }
                onOpen={setSelected}
                selected={selected}
                prefix=""
              />
            )}
          </div>
          <div className="min-h-0 overflow-auto">
            {selected ? (
              file.isError ? (
                <p className="p-3 text-xs text-red-600">{(file.error as Error).message}</p>
              ) : (
                <pre className="whitespace-pre-wrap break-words p-3 font-mono text-xs leading-5">{file.data?.text ?? "…"}</pre>
              )
            ) : (
              <p className="p-3 text-xs text-neutral-500">Pick a file to read it. The agent works on these files; its edits show here as they happen.</p>
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-2 font-mono text-xs">
            {[
              ...agentRuns.map((r) => ({ who: "agent" as const, command: String(r.arguments.command ?? ""), output: r.result ?? "", status: r.status })),
              ...log.map((l) => ({
                who: "you" as const,
                command: l.command,
                output: `${l.output}${l.timedOut ? "\n(stopped after 120 s)" : l.code !== null ? `\n(exit ${l.code})` : ""}`,
                status: l.code === 0 ? "done" : "error",
              })),
            ].map((r, i) => (
              <div key={i} className="mb-3">
                <div className={r.who === "agent" ? "text-amber-700 dark:text-amber-400" : "text-sky-700 dark:text-sky-400"}>
                  {r.who === "agent" ? "agent" : "you"} $ {r.command}
                  {r.status === "denied" ? "  (not run)" : ""}
                </div>
                <pre className="whitespace-pre-wrap break-words text-neutral-700 dark:text-neutral-300">{r.output.replace(/^\$ [^\n]*\n/, "")}</pre>
              </div>
            ))}
            {!agentRuns.length && !log.length && (
              <p className="text-neutral-500">
                The agent's commands show here with their output. Run your own below; they run in the working folder (up to 120 s).
              </p>
            )}
          </div>
          <form
            className="flex gap-2 border-t border-neutral-200 p-2 dark:border-neutral-800"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <span className="self-center font-mono text-xs text-neutral-500">$</span>
            <input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="a command, e.g. git status"
              aria-label="Run a command"
              className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none"
              disabled={running}
            />
            <button
              type="submit"
              disabled={running || !command.trim()}
              className="rounded-md bg-neutral-900 px-2 py-0.5 text-xs text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
            >
              {running ? "Running…" : "Run"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
