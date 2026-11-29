import { EFFORTS, clampEffort, isToggleEffort, type Effort } from "@myllama/core";
import { useEffect, useRef, useState } from "react";
import { IconBrain, IconChevronDown } from "../ui/icons.tsx";

const LABEL: Record<Effort, string> = { off: "Off", low: "Low", medium: "Medium", high: "High", max: "Max" };

interface Props {
  levels: Effort[];
  /** level chosen for models with a scale */
  effort: Effort;
  onEffortChange: (e: Effort) => void;
  /** switch for on/off models */
  thinkOn: boolean;
  onThinkChange: (v: boolean) => void;
}

/** "Think" toggle for on/off models, an effort menu for models with levels, nothing otherwise. */
export function EffortControl({ levels, effort, onEffortChange, thinkOn, onThinkChange }: Props) {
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

  if (!levels.length) return null;

  if (isToggleEffort(levels)) {
    return (
      <button
        type="button"
        onClick={() => onThinkChange(!thinkOn)}
        aria-pressed={thinkOn}
        title={thinkOn ? "Thinking on" : "Thinking off"}
        className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm ${
          thinkOn ? "bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        }`}
      >
        <IconBrain size={14} />
        Think
      </button>
    );
  }

  const effective = clampEffort(levels, effort) ?? effort;
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Thinking effort"
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center gap-1 rounded-full px-3 py-1.5 text-sm text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
      >
        <IconBrain size={14} />
        {LABEL[effective]}
        <IconChevronDown size={12} className="opacity-60" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute bottom-full left-0 z-30 mb-2 w-44 overflow-hidden rounded-xl border border-neutral-200 bg-white py-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-800"
        >
          <div className="px-3 pb-1 pt-1.5 text-xs font-medium text-neutral-500">Thinking effort</div>
          {EFFORTS.map((e) => {
            const ok = levels.includes(e);
            return (
              <button
                key={e}
                type="button"
                role="menuitemradio"
                aria-checked={e === effective}
                disabled={!ok}
                title={ok ? undefined : "Not supported by this model"}
                onClick={() => {
                  onEffortChange(e);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-sm disabled:opacity-35 ${
                  ok ? "hover:bg-neutral-100 dark:hover:bg-neutral-700/60" : ""
                } ${e === effective ? "font-semibold" : ""}`}
              >
                {LABEL[e]}
                {e === effective && <span aria-hidden>✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
