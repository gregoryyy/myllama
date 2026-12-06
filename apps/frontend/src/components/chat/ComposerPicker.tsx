// What the composer offers while you type (ROAD.md M32): `@` anywhere for things — a skill (loaded
// for the message), an MCP server's resource (read and attached like a file), a project document
// (@-mentioned) — and `/` at the start for actions, where MCP prompts join skills and workflows: a
// prompt with arguments asks for them first, then its text replaces the message for you to edit.
import { useState } from "react";
import type { McpPromptInfo } from "@myllama/core";

export interface PickItem {
  key: string;
  label: string;
  description?: string;
  run: () => void;
}

export interface PickSources {
  skills?: Array<{ name: string; description: string }>;
  resources?: Array<{ server: string; uri: string; name: string; description?: string }>;
  docs?: Array<{ stem: string; title: string }>;
  prompts?: Array<McpPromptInfo & { server: string }>;
}

export interface PickActions {
  /** replace the text typed after the last @ (and the @) with this */
  replaceMention: (text: string) => void;
  attachResource: (server: string, uri: string) => void;
  /** a prompt was picked: fill in its arguments, or get it now */
  choosePrompt: (p: McpPromptInfo & { server: string }) => void;
}

/** `… @rea` at the end of the text: what was typed after the @ (null: no mention being typed). */
export function mentionQuery(v: string): string | null {
  const m = /(?:^|\s)@([^\s@]*)$/.exec(v);
  return m ? m[1]! : null;
}

/** `/rev` at the start, no space yet: what was typed after the slash. */
export function promptQuery(v: string): string | null {
  const m = /^\/([\w.:-]*)$/.exec(v);
  return m ? m[1]! : null;
}

const has = (q: string, ...s: Array<string | undefined>) => s.some((x) => x?.toLowerCase().includes(q.toLowerCase()));

/** The things `@q` can mean: skills, resources, project documents (at most 10). */
export function mentionItems(q: string, src: PickSources, act: PickActions): PickItem[] {
  return [
    ...(src.skills ?? [])
      .filter((s) => has(q, s.name))
      .map((s) => ({ key: `skill:${s.name}`, label: `@${s.name}`, description: `skill · ${s.description}`, run: () => act.replaceMention(`@${s.name} `) })),
    ...(src.docs ?? [])
      .filter((d) => has(q, d.stem, d.title))
      .map((d) => ({ key: `doc:${d.stem}`, label: `@${d.stem}`, description: `project document · ${d.title}`, run: () => act.replaceMention(`@${d.stem} `) })),
    ...(src.resources ?? [])
      .filter((r) => has(q, r.name, r.uri, r.server))
      .map((r) => ({
        key: `res:${r.server}:${r.uri}`,
        label: `@${r.server}:${r.name}`,
        description: `attach from ${r.server}${r.description ? ` · ${r.description}` : ""}`,
        run: () => act.attachResource(r.server, r.uri),
      })),
  ].slice(0, 10);
}

/** MCP prompts `/q` can start: `/server:prompt`. */
export function promptItems(q: string, src: PickSources, act: PickActions): PickItem[] {
  return (src.prompts ?? [])
    .filter((p) => has(q, `${p.server}:${p.name}`, p.title))
    .map((p) => ({
      key: `prompt:${p.server}:${p.name}`,
      label: `/${p.server}:${p.name}`,
      description: `prompt · ${p.title ?? p.description ?? ""}`,
      run: () => act.choosePrompt(p),
    }));
}

/** A prompt's arguments, asked before it is filled in. */
export function PromptArgs({
  prompt,
  onDone,
  onCancel,
}: {
  prompt: McpPromptInfo & { server: string };
  onDone: (args: Record<string, string>) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const missing = prompt.arguments.some((a) => a.required && !values[a.name]?.trim());
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing) onDone(values);
      }}
      className="absolute bottom-full left-0 z-30 mb-2 flex w-full max-w-lg flex-col gap-2 rounded-xl border border-neutral-200 bg-white p-3 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
    >
      <div className="font-medium">
        /{prompt.server}:{prompt.name}
        {prompt.description && <span className="ml-2 font-normal text-neutral-500">{prompt.description}</span>}
      </div>
      {prompt.arguments.map((a, i) => (
        <label key={a.name} className="flex flex-col gap-0.5">
          <span className="text-xs text-neutral-500">
            {a.name}
            {a.required ? "" : " (optional)"}
            {a.description ? ` — ${a.description}` : ""}
          </span>
          <input
            autoFocus={i === 0}
            value={values[a.name] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [a.name]: e.target.value }))}
            onKeyDown={(e) => e.key === "Escape" && onCancel()}
            className="rounded-md border border-neutral-200 bg-transparent px-2 py-1 dark:border-neutral-700"
          />
        </label>
      ))}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={missing}
          className="rounded-md bg-neutral-900 px-2.5 py-1 text-xs text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
        >
          Insert
        </button>
        <button type="button" onClick={onCancel} className="rounded-md border border-neutral-200 px-2.5 py-1 text-xs dark:border-neutral-700">
          Cancel
        </button>
      </div>
    </form>
  );
}
