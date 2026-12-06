import type { ModelInfo, ProviderStatus } from "@myllama/core";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { navigate } from "../../router.ts";
import { formatBytes, formatTokens, modelLabel, providerLabel } from "../../util.ts";
import { IconBrain, IconChevronDown, IconEye, IconRefresh, IconSearch, IconTool } from "../ui/icons.tsx";

interface Props {
  models: ModelInfo[];
  value: string | null;
  onChange: (ref: string) => void;
  onRefresh?: () => void;
  loading?: boolean;
  /** bind ⌘K / Ctrl+K to this picker (only one picker on screen should) */
  shortcut?: boolean;
  placement?: "up" | "down";
  align?: "left" | "right";
  /** custom trigger; default is the model name with a chevron */
  renderTrigger?: (p: { toggle: () => void; open: boolean }) => ReactNode;
  heading?: string;
  /** shown at the bottom: providers without models and why */
  unavailable?: ProviderStatus[];
}

export function ModelPicker({
  models,
  value,
  onChange,
  onRefresh,
  loading,
  shortcut = false,
  placement = "up",
  align = "left",
  renderTrigger,
  heading,
  unavailable,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const chatModels = useMemo(() => models.filter((m) => m.capabilities.chat), [models]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? chatModels.filter((m) => m.ref.toLowerCase().includes(q)) : chatModels;
  }, [chatModels, query]);

  // Cmd/Ctrl+K opens the picker
  useEffect(() => {
    if (!shortcut) return;
    const onKey = (e: KeyboardEvent) => {
      // in an editor ⌘K rewrites the selection (M33)
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest(".mle"))) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcut]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCursor(
      Math.max(
        0,
        chatModels.findIndex((m) => m.ref === value),
      ),
    );
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const choose = (ref: string) => {
    onChange(ref);
    setOpen(false);
  };

  const current = chatModels.find((m) => m.ref === value);

  return (
    <div className="relative" ref={rootRef}>
      {renderTrigger ? (
        renderTrigger({ toggle: () => setOpen((o) => !o), open })
      ) : (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex max-w-[16rem] items-center gap-1 rounded-full px-3 py-1.5 text-sm text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
          title={shortcut ? "Choose model (⌘K)" : "Choose model"}
        >
          <span className="truncate">{current ? current.displayName : value ? modelLabel(value) : "Select a model"}</span>
          <IconChevronDown size={14} className="shrink-0 opacity-60" />
        </button>
      )}

      {open && (
        <div
          role="dialog"
          aria-label={heading ?? "Choose model"}
          className={`absolute z-30 w-[min(26rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-xl dark:border-neutral-700 dark:bg-neutral-800 ${
            placement === "up" ? "bottom-full mb-2" : "top-full mt-2"
          } ${align === "left" ? "left-0" : "right-0"}`}
        >
          {heading && <div className="px-3 pt-2 text-xs font-medium text-neutral-500">{heading}</div>}
          <div className="flex items-center gap-2 border-b border-neutral-200 px-3 py-2 dark:border-neutral-700">
            <IconSearch size={14} className="opacity-50" />
            <input
              ref={inputRef}
              // focus synchronously on mount so keystrokes right after ⌘K don't land in the composer
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setCursor(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setCursor((c) => Math.min(c + 1, filtered.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setCursor((c) => Math.max(c - 1, 0));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  const m = filtered[cursor];
                  if (m) choose(m.ref);
                } else if (e.key === "Escape") setOpen(false);
              }}
              placeholder="Search models"
              className="w-full bg-transparent text-sm outline-none placeholder:text-neutral-400"
            />
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                title="Refresh model list"
                className={`rounded p-1 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-700 ${loading ? "animate-spin" : ""}`}
              >
                <IconRefresh size={14} />
              </button>
            )}
          </div>
          <div className="max-h-80 overflow-y-auto py-1">
            {filtered.length === 0 && (
              <div className="px-3 py-6 text-center text-sm text-neutral-500">
                {chatModels.length === 0 ? "No chat models yet. Pull one with `ollama pull llama3.2`, or add an API key in Settings." : "No match"}
              </div>
            )}
            {filtered.map((m, i) => (
              <div key={m.ref}>
                {(i === 0 || filtered[i - 1]!.provider !== m.provider) && (
                  <div className="px-3 pb-1 pt-2 text-xs font-medium text-neutral-500">{providerLabel(m.provider)}</div>
                )}
                <button
                  type="button"
                  onMouseEnter={() => setCursor(i)}
                  onClick={() => choose(m.ref)}
                  className={`flex w-full items-center gap-3 px-3 py-2 text-left ${i === cursor ? "bg-neutral-100 dark:bg-neutral-700/60" : ""}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className={`truncate text-sm ${m.ref === value ? "font-semibold" : ""}`}>{m.displayName}</div>
                    <div className="truncate text-xs text-neutral-500">
                      {[
                        m.details?.parameterSize,
                        m.details?.quantization,
                        formatBytes(m.details?.sizeBytes),
                        m.contextWindow ? `${formatTokens(m.contextWindow)} ctx` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1.5 text-neutral-400">
                    {m.capabilities.vision && <IconEye size={14} aria-label="vision" />}
                    {m.capabilities.tools && <IconTool size={14} aria-label="tools" />}
                    {m.capabilities.thinking && <IconBrain size={14} aria-label="thinking" />}
                  </div>
                </button>
              </div>
            ))}
          </div>
          {unavailable && unavailable.length > 0 && (
            <div className="border-t border-neutral-200 px-3 py-2 text-xs text-neutral-500 dark:border-neutral-700">
              {unavailable.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-2 py-0.5">
                  <span className="truncate">
                    {providerLabel(s.id)}: {s.error ?? "unavailable"}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 underline hover:text-neutral-800 dark:hover:text-neutral-200"
                    onClick={() => {
                      setOpen(false);
                      navigate("/settings/providers");
                    }}
                  >
                    Settings
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
