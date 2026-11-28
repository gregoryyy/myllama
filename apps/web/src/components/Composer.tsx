import { NATIVE_SEARCH_LABEL, type Effort, type ModelInfo, type ProviderStatus } from "@myllama/core";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { EffortControl } from "./EffortControl.tsx";
import { IconFlask, IconPaperclip, IconSend, IconStop } from "./icons.tsx";
import { WebSearchControl } from "./WebSearchControl.tsx";
import { ModelPicker } from "./ModelPicker.tsx";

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
  webSearch: boolean;
  onWebSearchChange: (v: boolean) => void;
  /** search provider that would be used, or null when none is set up */
  searchProvider: string | null;
  preferNativeSearch: boolean;
  onPreferNativeSearchChange: (v: boolean) => void;
  research: boolean;
  onResearchChange: (v: boolean) => void;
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
}

export function Composer(p: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const model = p.models.find((m) => m.ref === p.modelRef);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [p.value]);

  useEffect(() => {
    ref.current?.focus();
  }, [p.autoFocusKey]);

  const submit = () => {
    if (p.streaming || !p.canSend || (!p.value.trim() && !p.hasAttachments)) return;
    p.onSend();
  };

  return (
    <div className="relative w-full">
      {p.overlay}
      {p.notice}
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
            const files = [...e.clipboardData.files];
            if (!p.onAttach || !files.length) return;
            e.preventDefault();
            p.onAttach(files);
          }}
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          placeholder={p.placeholder ?? "Send a message"}
          className="block max-h-[40vh] w-full resize-none bg-transparent px-3 py-2 leading-6 outline-none placeholder:text-neutral-400"
        />
        <div className="flex items-center gap-1 pt-1">
          {p.onAttach && (
            <label className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800" title="Attach files (or drop or paste them)">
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
          <WebSearchControl
            on={p.webSearch}
            onChange={p.onWebSearchChange}
            searchProvider={p.searchProvider}
            nativeLabel={model?.capabilities.nativeWebSearch ? (NATIVE_SEARCH_LABEL[model.provider] ?? `${model.provider} web search`) : null}
            preferNative={p.preferNativeSearch}
            onPreferNativeChange={p.onPreferNativeSearchChange}
          />
          {p.tools}
          {(() => {
            const usable = !!p.searchProvider || !!model?.capabilities.nativeWebSearch;
            const active = p.research && usable;
            return (
              <button
                type="button"
                onClick={() => p.onResearchChange(!p.research)}
                aria-pressed={active}
                disabled={!usable}
                title={
                  usable
                    ? active
                      ? "Deep research on: plans sub-questions, searches and reads, then writes a cited report"
                      : "Deep research: plan, search and read, then write a cited report"
                    : "Deep research needs web search (Settings → Search)"
                }
                className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm disabled:opacity-40 ${
                  active ? "bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                }`}
              >
                <IconFlask size={14} />
                Research
              </button>
            );
          })()}
          <div className="flex-1" />
          {p.meter}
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
      </form>
    </div>
  );
}
