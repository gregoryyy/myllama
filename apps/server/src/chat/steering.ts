// Steering a running answer (DESIGN.md §4.3): messages you send while an answer is being written join
// that answer instead of waiting for it. Each running answer has an inbox; the reply takes what's in it
// at the next point the model can use it: between tool rounds, after a tool call of an agent (Claude's
// PostToolUse hook), or when the model would stop (Claude's Stop hook, or another round for the others).

export class SteerInbox {
  private queue: string[] = [];

  push(text: string): void {
    this.queue.push(text);
  }

  /** Everything waiting, oldest first; the inbox is empty afterwards. */
  take(): string[] {
    const out = this.queue;
    this.queue = [];
    return out;
  }
}

const inboxes = new Map<string, SteerInbox>();

/** The inbox of a running answer (by its assistant node); closed when the answer ends. */
export function openInbox(nodeId: string): { inbox: SteerInbox; close: () => void } {
  const inbox = new SteerInbox();
  inboxes.set(nodeId, inbox);
  return { inbox, close: () => inboxes.get(nodeId) === inbox && inboxes.delete(nodeId) };
}

/** Add a message to a running answer. False when that answer isn't running (any more). */
export function steerAnswer(nodeId: string, text: string): boolean {
  const inbox = inboxes.get(nodeId);
  if (!inbox) return false;
  inbox.push(text);
  return true;
}

/** How a steering message reaches the model. */
export function steerNote(texts: string[]): string {
  return `The user added this while you were working; take it into account from here on:\n\n${texts.join("\n\n")}`;
}
