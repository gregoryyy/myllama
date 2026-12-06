// The composer's Compare control: up to two more models that answer the same message, side by side.
import type { ModelInfo } from "@myllama/core";
import { useRef, useState } from "react";
import { useDismiss } from "../../hooks/useDismiss.ts";
import { MAX_COMPARE } from "../../hooks/useCompare.ts";
import { modelLabel } from "../../util.ts";
import { IconColumns, IconTrash } from "../ui/icons.tsx";
import { ModelPicker } from "./ModelPicker.tsx";

export function CompareMenu(p: {
  models: ModelInfo[];
  /** the composer's model, which answers first */
  current: string | null;
  value: string[];
  onChange: (refs: string[]) => void;
  /** why comparing isn't possible now (deep research, agent mode) */
  disabledReason?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const active = p.value.length > 0 && !p.disabledReason;
  const name = (r: string) => p.models.find((m) => m.ref === r)?.displayName ?? modelLabel(r);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={
          p.disabledReason ??
          (active ? `Also answered by ${p.value.map(name).join(" and ")}, side by side` : "Compare: have other models answer the same message, side by side")
        }
        className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm ${
          active ? "bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        } ${p.disabledReason && p.value.length ? "opacity-50" : ""}`}
      >
        <IconColumns size={14} />
        Compare
        {active && <span className="ml-0.5 rounded-full bg-teal-100 px-1.5 text-xs tabular-nums dark:bg-teal-900/60">{p.value.length + 1}</span>}
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-30 mb-2 w-[22rem] rounded-xl border border-neutral-200 bg-white p-3 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          <div className="font-medium">Compare models</div>
          <p className="mt-0.5 text-xs text-neutral-500">
            Each message is answered by {p.current ? name(p.current) : "the composer's model"} and the models below, at the same time. The answers show side by
            side; you pick the one to continue with.
          </p>
          {p.disabledReason && <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">{p.disabledReason}</p>}
          <div className="mt-2 flex flex-col gap-1.5">
            {p.value.map((r, i) => (
              <div key={r} className="flex items-center gap-1">
                <ModelPicker models={p.models} value={r} onChange={(next) => p.onChange(p.value.map((x, j) => (j === i ? next : x)))} placement="up" />
                <button
                  type="button"
                  onClick={() => p.onChange(p.value.filter((_, j) => j !== i))}
                  title="Remove"
                  aria-label={`Stop comparing with ${name(r)}`}
                  className="rounded p-1 text-neutral-400 hover:text-red-600"
                >
                  <IconTrash size={13} />
                </button>
              </div>
            ))}
            {p.value.length < MAX_COMPARE && (
              <ModelPicker
                models={p.models.filter((m) => m.ref !== p.current && !p.value.includes(m.ref))}
                value={null}
                onChange={(next) => p.onChange([...p.value, next])}
                placement="up"
                heading="Also answer with"
                renderTrigger={({ toggle }) => (
                  <button
                    type="button"
                    onClick={toggle}
                    className="self-start rounded-lg px-2 py-1 text-sm text-teal-700 hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/40"
                  >
                    + {p.value.length ? "Another model" : "Add a model"}
                  </button>
                )}
              />
            )}
          </div>
          {p.value.length > 0 && (
            <button type="button" onClick={() => p.onChange([])} className="mt-2 text-xs text-neutral-500 underline">
              Turn comparing off
            </button>
          )}
        </div>
      )}
    </div>
  );
}
