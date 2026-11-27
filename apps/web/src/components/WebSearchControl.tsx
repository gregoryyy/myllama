import { useEffect, useRef, useState } from "react";
import { IconChevronDown, IconGlobe } from "./icons.tsx";

interface Props {
  on: boolean;
  onChange: (v: boolean) => void;
  /** myllama's search provider (SearXNG, Brave…), or null when none is set up */
  searchProvider: string | null;
  /** label of the selected model's own search tool ("Claude web search"), when it has one */
  nativeLabel: string | null;
  preferNative: boolean;
  onPreferNativeChange: (v: boolean) => void;
}

/** "Web" toggle; when the model has its own search tool, a menu chooses between that and myllama's search. */
export function WebSearchControl({ on, onChange, searchProvider, nativeLabel, preferNative, onPreferNativeChange }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const usable = !!searchProvider || !!nativeLabel;
  const useNative = !!nativeLabel && (preferNative || !searchProvider);
  const engine = useNative ? nativeLabel : searchProvider;
  const active = on && usable;
  const tone = active ? "bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800";

  return (
    <div className="relative flex" ref={ref}>
      <button
        type="button"
        onClick={() => onChange(!on)}
        aria-pressed={active}
        disabled={!usable}
        title={usable ? (active ? `Web search on (${engine})` : "Search the web while answering") : "No web search provider is set up (Settings → Search)"}
        className={`flex items-center gap-1 py-1.5 pl-3 text-sm disabled:opacity-40 ${nativeLabel ? "rounded-l-full pr-1.5" : "rounded-full pr-3"} ${tone}`}
      >
        <IconGlobe size={14} />
        Web
      </button>
      {nativeLabel && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-haspopup="menu"
          aria-expanded={open}
          title="Choose how to search"
          aria-label="Choose how to search"
          className={`rounded-r-full py-1.5 pl-0.5 pr-2 ${tone}`}
        >
          <IconChevronDown size={12} className="opacity-70" />
        </button>
      )}
      {open && nativeLabel && (
        <div role="menu" className="absolute bottom-full left-0 z-30 mb-2 w-64 overflow-hidden rounded-xl border border-neutral-200 bg-white py-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-800">
          <div className="px-3 pb-1 pt-1.5 text-xs font-medium text-neutral-500">Search with</div>
          {[
            { native: true, label: nativeLabel, hint: "The model searches as needed and cites what it uses", disabled: false },
            {
              native: false,
              label: searchProvider ? `myllama search (${searchProvider})` : "myllama search",
              hint: searchProvider ? "Searches your message first; works the same for every model" : "Not set up (Settings → Search)",
              disabled: !searchProvider,
            },
          ].map((o) => (
            <button
              key={String(o.native)}
              type="button"
              role="menuitemradio"
              aria-checked={useNative === o.native}
              disabled={o.disabled}
              onClick={() => {
                onPreferNativeChange(o.native);
                onChange(true);
                setOpen(false);
              }}
              className="flex w-full items-start justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-neutral-100 disabled:opacity-40 dark:hover:bg-neutral-700/60"
            >
              <span>
                <span className={useNative === o.native ? "font-semibold" : ""}>{o.label}</span>
                <span className="block text-xs text-neutral-500">{o.hint}</span>
              </span>
              {useNative === o.native && <span aria-hidden>✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
