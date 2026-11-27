import type { Effort, ModelInfo, ProviderStatus } from "@myllama/core";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { EffortControl } from "./EffortControl.tsx";
import { IconGlobe, IconSend, IconStop } from "./icons.tsx";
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
  /** providers that offer no models right now (no key, unreachable) */
  unavailable?: ProviderStatus[];
  autoFocusKey?: string | null;
  notice?: ReactNode;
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
    if (p.streaming || !p.canSend || !p.value.trim()) return;
    p.onSend();
  };

  return (
    <div className="w-full">
      {p.notice}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="rounded-3xl border border-neutral-200 bg-white p-2 shadow-sm focus-within:border-neutral-300 dark:border-neutral-700 dark:bg-neutral-800/60 dark:focus-within:border-neutral-600"
      >
        <textarea
          ref={ref}
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          placeholder="Send a message"
          className="block max-h-[40vh] w-full resize-none bg-transparent px-3 py-2 leading-6 outline-none placeholder:text-neutral-400"
        />
        <div className="flex items-center gap-1 pt-1">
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
          <button
            type="button"
            onClick={() => p.onWebSearchChange(!p.webSearch)}
            aria-pressed={p.webSearch && !!p.searchProvider}
            disabled={!p.searchProvider}
            title={p.searchProvider ? (p.webSearch ? `Web search on (${p.searchProvider})` : "Search the web before answering") : "No web search provider is set up (Settings → Search)"}
            className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm disabled:opacity-40 ${
              p.webSearch && p.searchProvider
                ? "bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            }`}
          >
            <IconGlobe size={14} />
            Web
          </button>
          <div className="flex-1" />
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
              disabled={!p.canSend || !p.value.trim()}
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
