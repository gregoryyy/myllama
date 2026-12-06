// Settings → Rules (ROAD.md §2 M18): rules myllama enforces around every chat turn, whatever
// the model says. ~/.myllama/rules.yaml in the editor, the rules it read (and problems), and the last
// rules that fired.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { FileEditor } from "../canvas/FileEditor.tsx";
import { btnSm } from "../ui/ui.tsx";

const EXAMPLE = `rules:
  # stop a tool call: the model is told why, however often it tries
  - name: No internal hosts
    on: before_tool          # before_send | before_tool | after_tool | after_answer
    tool: web_fetch          # a tool name; * matches anything (mcp__github__*, api__*)
    match: intranet\\.example  # a regular expression the call (or text) must contain
    action: block            # block | ask | rewrite | note | command
    message: Internal hosts are off limits.

  # make a call wait for your OK, even if the tool normally runs by itself
  - name: Ask before sending mail
    on: before_tool
    tool: mcp__mail__*
    action: ask

  # change what a tool returned before the model sees it
  - name: Hide card numbers
    on: after_tool
    action: rewrite
    match: \\b\\d{4}[ -]?\\d{4}[ -]?\\d{4}[ -]?\\d{4}\\b
    replace: "[card]"

  # run your own check: the event as JSON on stdin; exit 2 says no (stderr is the reason),
  # or print JSON: {"decision": "allow" | "deny" | "ask", "message": "...", "arguments": {...}, "text": "..."}
  - name: Check commands
    on: before_tool
    tool: Bash
    action: command
    command: ./checks/bash-guard.sh
`;

const EVENT: Record<string, string> = {
  before_send: "before sending",
  before_tool: "before a tool call",
  after_tool: "after a tool call",
  after_answer: "after the answer",
};

export function RulesTab() {
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ["rules"], queryFn: api.rules });
  const [showExample, setShowExample] = useState(false);
  const list = rules.data?.rules ?? [];
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-neutral-500">
        Rules are enforced by myllama around every chat turn, whatever the model says: block a tool call, make it ask first, change what goes to the model or
        comes back from a tool, add a note to an answer, or run your own check. Each time a rule fires, the answer shows it. Rules here apply to every chat; a
        project's <code>rules.yaml</code> applies to its chats, and a skill's <code>rules.yaml</code> while the skill is loaded.
      </p>

      {rules.data?.errors.length ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {rules.data.errors.map((e) => (
            <div key={e}>{e}</div>
          ))}
        </div>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="font-medium">Rules in use</h2>
        {list.length === 0 ? (
          <p className="text-sm text-neutral-500">No rules yet. Write them below (an example shows the format).</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-neutral-500">
                  <th className="pb-1 pr-3 font-normal">Rule</th>
                  <th className="pb-1 pr-3 font-normal">When</th>
                  <th className="pb-1 pr-3 font-normal">Does</th>
                  <th className="pb-1 font-normal">From</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => (
                  <tr
                    key={`${r.source}/${r.name}`}
                    className={`border-t border-neutral-100 align-top dark:border-neutral-800 ${r.enabled ? "" : "opacity-50"}`}
                  >
                    <td className="py-1.5 pr-3">
                      <div className="font-medium">{r.name}</div>
                      {r.message && <div className="text-xs text-neutral-500">{r.message}</div>}
                    </td>
                    <td className="py-1.5 pr-3 text-xs">
                      {EVENT[r.on]}
                      {r.tool ? ` · ${r.tool}` : ""}
                      {r.match ? (
                        <>
                          {" "}
                          · <code>{r.match}</code>
                        </>
                      ) : null}
                      {r.project ? ` · project ${r.project}` : ""}
                      {r.skill ? ` · skill ${r.skill}` : ""}
                    </td>
                    <td className="py-1.5 pr-3 text-xs">{r.enabled ? r.action : `${r.action} (off)`}</td>
                    <td className="py-1.5 font-mono text-xs text-neutral-500">{r.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 font-medium">rules.yaml</h2>
          <button type="button" className={btnSm} onClick={() => setShowExample((v) => !v)}>
            {showExample ? "Hide the example" : "Show an example"}
          </button>
        </div>
        {showExample && <pre className="overflow-x-auto rounded-lg bg-neutral-50 p-3 text-xs dark:bg-neutral-900">{EXAMPLE}</pre>}
        <FileEditor path="rules.yaml" className="h-80" placeholder={EXAMPLE} onSaved={() => void qc.invalidateQueries({ queryKey: ["rules"] })} />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-medium">Recently fired</h2>
        {(rules.data?.log ?? []).length === 0 ? (
          <p className="text-sm text-neutral-500">Nothing since myllama started.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {rules.data!.log.map((f, i) => (
              <li key={i} className="flex flex-wrap gap-x-2">
                <span className="text-xs text-neutral-500">{new Date(f.at).toLocaleTimeString()}</span>
                <span className="font-medium">{f.rule}</span>
                <span className="text-neutral-600 dark:text-neutral-400">{f.detail}</span>
                {f.conversationId && (
                  <button type="button" className="text-xs text-neutral-500 underline" onClick={() => navigate(`/c/${f.conversationId}`)}>
                    open chat
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
