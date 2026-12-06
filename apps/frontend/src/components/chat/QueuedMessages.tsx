// Above the composer: messages waiting for the running answer to finish (queued), and ones on their
// way into it (steering).
import type { QueuedMessage } from "../../hooks/useMessageQueue.ts";
import { IconSend, IconTrash } from "../ui/icons.tsx";

export function QueuedMessages(p: {
  queue: QueuedMessage[];
  steering: QueuedMessage[];
  busy: boolean;
  onSteer: (m: QueuedMessage) => void;
  onEdit: (m: QueuedMessage) => void;
  onRemove: (id: string) => void;
  onSendNext: () => void;
}) {
  if (!p.queue.length && !p.steering.length) return null;
  return (
    <div className="mb-2 flex flex-col gap-1 text-sm" role="group" aria-label="Waiting messages">
      {p.steering.map((m) => (
        <div
          key={m.id}
          className="flex items-center gap-2 rounded-xl border border-dashed border-amber-300 bg-amber-50/60 px-3 py-1.5 dark:border-amber-700 dark:bg-amber-950/30"
        >
          <span className="shrink-0 text-xs font-medium text-amber-700 dark:text-amber-300">Steering</span>
          <span className="min-w-0 flex-1 truncate text-neutral-700 dark:text-neutral-300">{m.text}</span>
          <span className="shrink-0 text-xs text-neutral-500">reaches the model at its next step</span>
        </div>
      ))}
      {p.queue.map((m, i) => (
        <div
          key={m.id}
          className="group flex items-center gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-1.5 dark:border-neutral-700 dark:bg-neutral-800/50"
        >
          <span className="shrink-0 text-xs font-medium text-neutral-500">{i === 0 ? "Next" : `Queued ${i + 1}`}</span>
          <button
            type="button"
            onClick={() => p.onEdit(m)}
            title="Edit (moves it back into the composer)"
            className="min-w-0 flex-1 truncate text-left text-neutral-700 dark:text-neutral-300"
          >
            {m.text}
          </button>
          {p.busy ? (
            <button
              type="button"
              onClick={() => p.onSteer(m)}
              title="Add it to the running answer instead of waiting"
              className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-amber-700 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/40"
            >
              Steer now
            </button>
          ) : (
            i === 0 && (
              <button
                type="button"
                onClick={p.onSendNext}
                title="Send it now"
                className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-neutral-600 hover:bg-neutral-200 dark:text-neutral-300 dark:hover:bg-neutral-700"
              >
                <IconSend size={12} /> Send
              </button>
            )
          )}
          <button
            type="button"
            onClick={() => p.onRemove(m.id)}
            title="Remove"
            aria-label="Remove queued message"
            className="shrink-0 rounded-md p-1 text-neutral-400 hover:text-red-600"
          >
            <IconTrash size={13} />
          </button>
        </div>
      ))}
      {!p.busy && p.queue.length > 0 && (
        <div className="px-1 text-xs text-neutral-500">Queued messages go out one by one after an answer finishes. After a stop they wait for you.</div>
      )}
    </div>
  );
}
