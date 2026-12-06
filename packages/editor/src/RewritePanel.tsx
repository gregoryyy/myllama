// ⌘K on a selection (ROAD.md M33): a box for an instruction ("shorter", "in German", "as a table"),
// then the model's version of the selection, to replace it with (⌘↵) or not (Esc). The caller
// decides which model writes it (the chat's) and masks it like the chat.
import { useEffect, useRef, useState } from "react";

export interface RewriteAsk {
  from: number;
  to: number;
  text: string;
}

export function RewritePanel(p: {
  ask: RewriteAsk;
  rewrite: (text: string, instruction: string) => Promise<string>;
  onReplace: (text: string) => void;
  onClose: () => void;
}) {
  const [instruction, setInstruction] = useState("");
  const [state, setState] = useState<{ busy: boolean; result: string | null; error: string | null }>({ busy: false, result: null, error: null });
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const go = async () => {
    if (!instruction.trim() || state.busy) return;
    setState({ busy: true, result: null, error: null });
    try {
      setState({ busy: false, result: await p.rewrite(p.ask.text, instruction.trim()), error: null });
    } catch (e) {
      setState({ busy: false, result: null, error: (e as Error).message });
    }
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      p.onClose();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && state.result !== null) {
      e.preventDefault();
      p.onReplace(state.result);
    }
  };
  return (
    <div className="mle-rewrite" onKeyDown={keys} role="dialog" aria-label="Rewrite the selection">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
        className="mle-rewrite-row"
      >
        <input
          ref={input}
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder={`Rewrite the selection (${p.ask.text.length} characters): e.g. shorter, more formal, in German`}
          aria-label="How to rewrite the selection"
        />
        <button type="submit" disabled={!instruction.trim() || state.busy}>
          {state.busy ? "Writing…" : "Rewrite"}
        </button>
        <button type="button" onClick={p.onClose} aria-label="Close">
          Esc
        </button>
      </form>
      {state.error && <div className="mle-rewrite-error">{state.error}</div>}
      {state.result !== null && (
        <>
          <pre className="mle-rewrite-result">{state.result}</pre>
          <div className="mle-rewrite-row">
            <button type="button" onClick={() => p.onReplace(state.result!)}>
              Replace (⌘↵)
            </button>
            <button type="button" onClick={() => void go()}>
              Again
            </button>
          </div>
        </>
      )}
    </div>
  );
}
