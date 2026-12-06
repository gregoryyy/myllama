// A compared message's answers side by side (one column per version), with the one the chat continues
// from marked and a button to continue with another.
import type { MessageNode, ModelInfo } from "@myllama/core";
import type { ReactNode } from "react";
import { modelLabel, providerLabel } from "../../util.ts";
import { IconColumns } from "../ui/icons.tsx";

export function CompareGrid(p: {
  answers: MessageNode[];
  /** the version the chat continues from */
  activeId: string;
  models: ModelInfo[];
  /** wider than the text column (no canvas open) */
  wide: boolean;
  busy: boolean;
  render: (n: MessageNode) => ReactNode;
  onChoose: (n: MessageNode) => void;
  onClose: () => void;
}) {
  const cols = Math.min(p.answers.length, 3);
  const name = (ref?: string) => {
    if (!ref) return "Answer";
    const m = p.models.find((x) => x.ref === ref);
    const provider = ref.slice(0, ref.indexOf(":"));
    return `${m?.displayName ?? modelLabel(ref)}${provider && provider !== "ollama" ? ` · ${providerLabel(provider)}` : ""}`;
  };
  return (
    <div className={p.wide ? "md:-mx-24 xl:-mx-48" : ""}>
      <div className="mb-2 flex items-center gap-2 text-xs text-neutral-500">
        <IconColumns size={13} />
        <span>{p.answers.length} answers side by side; the chat continues from the one marked</span>
        <button type="button" onClick={p.onClose} className="ml-auto underline">
          Show one
        </button>
      </div>
      <div className={`grid gap-3 ${cols === 3 ? "lg:grid-cols-3" : "md:grid-cols-2"}`}>
        {p.answers.map((n) => {
          const active = n.id === p.activeId;
          return (
            <div
              key={n.id}
              className={`flex min-w-0 flex-col rounded-xl border px-3 py-2 ${active ? "border-teal-300 bg-teal-50/30 dark:border-teal-800 dark:bg-teal-950/10" : "border-neutral-200 dark:border-neutral-800"}`}
            >
              <div className="mb-1 flex items-center gap-2 border-b border-neutral-100 pb-1.5 text-xs dark:border-neutral-800">
                <span className="min-w-0 flex-1 truncate font-medium text-neutral-700 dark:text-neutral-300" title={n.modelRef}>
                  {name(n.modelRef)}
                </span>
                {active ? (
                  <span className="shrink-0 rounded-full bg-teal-100 px-2 py-0.5 text-teal-800 dark:bg-teal-900/60 dark:text-teal-200">
                    Continuing with this
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={p.busy}
                    onClick={() => p.onChoose(n)}
                    className="shrink-0 rounded-full border border-neutral-200 px-2 py-0.5 text-neutral-600 hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
                  >
                    Continue with this
                  </button>
                )}
              </div>
              <div className="min-w-0 text-[0.95rem]">{p.render(n)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
