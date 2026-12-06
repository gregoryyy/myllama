import type { Effort, ModelInfo, ProviderStatus } from "@myllama/core";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ComposerSlotProps } from "@myllama/extension-api/web";
import { EffortControl } from "./EffortControl.tsx";
import { IconPaperclip, IconSend, IconStop } from "../ui/icons.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { mentionItems, mentionQuery, promptItems, promptQuery, PromptArgs, type PickItem, type PickSources } from "./ComposerPicker.tsx";
import type { McpPromptInfo } from "@myllama/core";

interface Props {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  canSend: boolean;
  models: ModelInfo[];
  modelRef: string | null;
  onModelChange: (ref: string) => void;
  onRefreshModels: () => void;
  modelsLoading: boolean;
  effort: Effort;
  onEffortChange: (e: Effort) => void;
  think: boolean;
  onThinkChange: (v: boolean) => void;
  /** search provider that would be used, or null when none is set up */
  searchProvider: string | null;
  /** providers that offer no models right now (no key, unreachable) */
  unavailable?: ProviderStatus[];
  autoFocusKey?: string | null;
  notice?: ReactNode;
  /** context meter ring, shown next to the send button */
  meter?: ReactNode;
  /** floating panel anchored above the composer (context details) */
  overlay?: ReactNode;
  placeholder?: string;
  /** attached files (chips above the text) */
  attachments?: ReactNode;
  onAttach?: (files: File[]) => void;
  /** files are attached, so an empty text can be sent */
  hasAttachments?: boolean;
  /** the Tools menu (models that can call tools) */
  tools?: ReactNode;
  /** skills for `/skill name` (suggested while typing it) */
  skills?: Array<{ name: string; description: string }>;
  /** workflows for `/workflow name` (suggested while typing it) */
  workflows?: Array<{ name: string; title: string; description?: string; inputs: Array<{ name: string; default?: string }> }>;
  /** the helper model's guess at the next message (M33): gray in the empty box; Tab fills it in, Enter sends it */
  ghost?: string | null;
  onSendGhost?: (text: string) => void;
  /** what @ and / offer besides skills and workflows (M32): MCP resources and prompts, project documents */
  pick?: PickSources;
  /** attach an MCP resource (read now, like a file) */
  onAttachResource?: (server: string, uri: string) => Promise<void>;
  /** an MCP prompt filled in: its text */
  onPrompt?: (server: string, name: string, args: Record<string, string>) => Promise<string>;
  /** while an answer runs: send the text after it (Enter) */
  onQueue?: () => void;
  /** while an answer runs: add the text to it (⌘/Ctrl+Enter) */
  onSteer?: () => void;
  /** messages waiting (queued, steering), shown above the box */
  queued?: ReactNode;
  /** the Compare control (other models answering side by side) */
  compare?: ReactNode;
  /** what extensions add (M34): next to the tools (deep research), next to the send button (dictation, talk) */
  slots?: (p: ComposerSlotProps) => Array<{ id: string; tools?: ReactNode; end?: ReactNode }>;
}

/** `/wo…`, `/workflow na…` at the start: the part of a workflow name typed so far */
function workflowQuery(v: string): string | null {
  const m = /^\/w(?:o(?:r(?:k(?:f(?:l(?:o(?:w)?)?)?)?)?)?)?$/.exec(v) ?? /^\/workflow\s+([\w-]*)$/.exec(v);
  return m ? (m[1] ?? "") : null;
}

/** `/`, `/sk…`, `/skill par…` at the start: the part of a skill name typed so far */
function skillQuery(v: string): string | null {
  const m = /^\/(?:s(?:k(?:i(?:l(?:l)?)?)?)?)?$/.exec(v) ?? /^\/skill\s+([\w-]*)$/.exec(v);
  return m ? (m[1] ?? "") : null;
}

export function Composer(p: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const model = p.models.find((m) => m.ref === p.modelRef);

  // biome-ignore lint/correctness/useExhaustiveDependencies: predates the linter; not reviewed yet
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [p.value]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: predates the linter; not reviewed yet
  useEffect(() => {
    ref.current?.focus();
  }, [p.autoFocusKey]);

  const submit = (steer = false) => {
    if (p.streaming) {
      // while an answer runs, Enter queues the message and ⌘/Ctrl+Enter adds it to the answer
      if (!p.value.trim()) return;
      if (steer && p.onSteer) p.onSteer();
      else p.onQueue?.();
      return;
    }
    if (!p.canSend || (!p.value.trim() && !p.hasAttachments)) return;
    p.onSend();
  };
  const typingWhileBusy = p.streaming && !!p.value.trim();
  const ghostOn = !!p.ghost && !p.value && !p.streaming;
  // dictated text goes after what's typed (the value when the transcript arrives, not when recording started)
  const valueRef = useRef(p.value);
  valueRef.current = p.value;
  const [dictateError, setDictateError] = useState<string | null>(null);
  const addDictated = (text: string) => {
    const v = valueRef.current;
    p.onChange(v && !/\s$/.test(v) ? `${v} ${text}` : `${v}${text}`);
    ref.current?.focus();
  };
  const slots = p.slots?.({ insertText: addDictated, setError: setDictateError, model: model ?? null, searchProvider: p.searchProvider }) ?? [];

  const [promptForm, setPromptForm] = useState<(McpPromptInfo & { server: string }) | null>(null);
  const fillPrompt = (pr: McpPromptInfo & { server: string }, args: Record<string, string>) => {
    setPromptForm(null);
    p.onPrompt?.(pr.server, pr.name, args)
      .then((text) => {
        p.onChange(text);
        ref.current?.focus();
      })
      .catch((err: Error) => setDictateError(`${pr.server}: ${err.message}`));
  };
  const acts = {
    replaceMention: (text: string) => {
      p.onChange(p.value.replace(/@[^\s@]*$/, text));
      ref.current?.focus();
    },
    attachResource: (server: string, uri: string) => {
      p.onChange(p.value.replace(/@[^\s@]*$/, ""));
      p.onAttachResource?.(server, uri).catch((err: Error) => setDictateError(`${server}: ${err.message}`));
      ref.current?.focus();
    },
    choosePrompt: (pr: McpPromptInfo & { server: string }) => (pr.arguments.length ? setPromptForm(pr) : fillPrompt(pr, {})),
  };
  const mq = p.pick ? mentionQuery(p.value) : null;
  const pq = p.pick ? promptQuery(p.value) : null;
  const sq = p.skills?.length ? skillQuery(p.value) : null;
  const wq = p.workflows?.length ? workflowQuery(p.value) : null;
  // skills and workflows share the list: `/skill name` and `/workflow name key=default…`
  const matches = [
    ...(sq === null
      ? []
      : (p.skills ?? [])
          .filter((s) => s.name.includes(sq.toLowerCase()))
          .sort((a, b) => Number(!a.name.startsWith(sq.toLowerCase())) - Number(!b.name.startsWith(sq.toLowerCase())))
          .map((s) => ({ name: s.name, description: s.description, insert: `/skill ${s.name} `, label: `/skill ${s.name}` }))),
    ...(wq === null
      ? []
      : (p.workflows ?? [])
          .filter((w) => w.name.includes(wq.toLowerCase()))
          .map((w) => ({
            name: w.name,
            description: w.description ?? w.title,
            insert: `${`/workflow ${w.name} ${w.inputs.map((i) => `${i.name}=${i.default ?? ""}`).join(" ")}`.trimEnd()} `,
            label: `/workflow ${w.name}`,
          }))),
  ].slice(0, 8);
  const choose = (insert: string) => {
    p.onChange(insert);
    ref.current?.focus();
  };
  const items: PickItem[] = [
    ...matches.map((m) => ({ key: m.label, label: m.label, description: m.description, run: () => choose(m.insert) })),
    ...(pq !== null && p.pick ? promptItems(pq, p.pick, acts) : []),
    ...(mq !== null && p.pick ? mentionItems(mq, p.pick, acts) : []),
  ].slice(0, 10);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const showSkills = items.length > 0 && dismissed !== p.value && !promptForm;
  // biome-ignore lint/correctness/useExhaustiveDependencies: predates the linter; not reviewed yet
  useEffect(() => setPick(0), [sq, mq, pq]);

  return (
    <div className="relative w-full">
      {p.overlay}
      {p.notice}
      {p.queued}
      {dictateError && (
        <div className="mb-2 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          <span className="flex-1">{dictateError}</span>
          <button type="button" onClick={() => setDictateError(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      )}
      {showSkills && (
        <div
          role="listbox"
          aria-label="Skills"
          className="absolute bottom-full left-0 z-30 mb-2 w-full max-w-lg rounded-xl border border-neutral-200 bg-white p-1 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
        >
          <div className="px-2 py-1 text-xs text-neutral-500">
            {mq !== null
              ? "Mention a skill or document, or attach a resource"
              : wq !== null && sq === null
                ? "Run a workflow"
                : "Use a skill, a prompt or a workflow"}
          </div>
          {items.map((s, i) => (
            <button
              key={s.key}
              type="button"
              role="option"
              aria-selected={i === pick}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => s.run()}
              onMouseEnter={() => setPick(i)}
              className={`flex w-full flex-col items-start rounded-lg px-2 py-1.5 text-left ${i === pick ? "bg-neutral-100 dark:bg-neutral-800" : ""}`}
            >
              <span className="font-medium">{s.label}</span>
              <span className="line-clamp-1 text-xs text-neutral-500">{s.description}</span>
            </button>
          ))}
        </div>
      )}
      {promptForm && <PromptArgs prompt={promptForm} onDone={(args) => fillPrompt(promptForm, args)} onCancel={() => setPromptForm(null)} />}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onDragOver={(e) => {
          if (p.onAttach && e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!p.onAttach || !e.dataTransfer.files.length) return;
          e.preventDefault();
          p.onAttach([...e.dataTransfer.files]);
        }}
        className="rounded-3xl border border-neutral-200 bg-white p-2 shadow-sm focus-within:border-neutral-300 dark:border-neutral-700 dark:bg-neutral-800/60 dark:focus-within:border-neutral-600"
      >
        {p.attachments}
        <textarea
          ref={ref}
          onPaste={(e) => {
            // a screenshot or copied image becomes an attachment (M33): from the files, else the items
            const files = [...e.clipboardData.files];
            if (!files.length) for (const it of e.clipboardData.items) if (it.kind === "file" && it.getAsFile()) files.push(it.getAsFile()!);
            if (!p.onAttach || !files.length) return;
            // text that came with it (a copied web page) is pasted as well
            if (!e.clipboardData.getData("text/plain").trim()) e.preventDefault();
            p.onAttach(files);
          }}
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
          onKeyDown={(e) => {
            if (showSkills && !e.nativeEvent.isComposing) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setPick((i) => (i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                (items[pick] ?? items[0]!).run();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissed(p.value);
                return;
              }
            }
            // the proposed next message (M33): Tab fills it in to edit, Enter sends it as it is
            if (ghostOn && e.key === "Tab" && !e.shiftKey) {
              e.preventDefault();
              p.onChange(p.ghost!);
              return;
            }
            if (ghostOn && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && p.onSendGhost && p.canSend) {
              e.preventDefault();
              p.onSendGhost(p.ghost!);
              return;
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit(e.metaKey || e.ctrlKey);
            }
          }}
          rows={1}
          placeholder={
            p.streaming ? "Write the next message: Enter queues it, ⌘↵ steers the running answer" : ghostOn ? p.ghost! : (p.placeholder ?? "Send a message")
          }
          title={ghostOn ? "Suggested: Tab to edit it, Enter to send it, or type your own" : undefined}
          className="block max-h-[40vh] w-full resize-none bg-transparent px-3 py-2 leading-6 outline-none placeholder:text-neutral-400"
        />
        <div className="flex flex-wrap items-center gap-1 pt-1">
          {p.onAttach && (
            <label
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              title="Attach files (or drop or paste them)"
            >
              <IconPaperclip size={17} />
              <input
                type="file"
                multiple
                className="hidden"
                aria-label="Attach files"
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  if (files.length) p.onAttach!(files);
                }}
              />
            </label>
          )}
          <ModelPicker
            models={p.models}
            value={p.modelRef}
            onChange={p.onModelChange}
            onRefresh={p.onRefreshModels}
            loading={p.modelsLoading}
            unavailable={p.unavailable}
            shortcut
          />
          <EffortControl
            levels={model?.capabilities.effortLevels ?? []}
            effort={p.effort}
            onEffortChange={p.onEffortChange}
            thinkOn={p.think}
            onThinkChange={p.onThinkChange}
          />
          {p.tools}
          {slots.map((x) => x.tools && <Fragment key={x.id}>{x.tools}</Fragment>)}
          {p.compare}
          {/* meter, mic, steer/queue and send stay together on the right (they wrap below when the box is narrow) */}
          <div className="ml-auto flex items-center gap-1">
            {p.meter}
            {slots.map((x) => x.end && <Fragment key={x.id}>{x.end}</Fragment>)}
            {typingWhileBusy && p.onSteer && (
              <button
                type="button"
                onClick={() => submit(true)}
                title="Add this to the running answer (⌘↵): the model takes it at its next step"
                className="rounded-full px-3 py-1.5 text-sm text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40"
              >
                Steer
              </button>
            )}
            {typingWhileBusy && p.onQueue && (
              <button
                type="button"
                onClick={() => submit(false)}
                title="Send this after the running answer (Enter)"
                className="rounded-full px-3 py-1.5 text-sm text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                Queue
              </button>
            )}
            {p.streaming ? (
              <button
                type="button"
                onClick={p.onStop}
                title="Stop"
                aria-label="Stop"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900"
              >
                <IconStop size={14} />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!p.canSend || (!p.value.trim() && !p.hasAttachments)}
                title="Send"
                aria-label="Send"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-neutral-900 text-white disabled:opacity-30 dark:bg-neutral-100 dark:text-neutral-900"
              >
                <IconSend size={16} />
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
