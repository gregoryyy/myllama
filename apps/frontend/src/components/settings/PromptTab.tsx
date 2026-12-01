// Settings → Prompt: the global system prompt ~/.myllama/AGENTS.md (DESIGN.md §11.1 item 1), sent first in
// every chat, before project instructions.
import { FileEditor } from "../canvas/FileEditor.tsx";

export function PromptTab() {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-neutral-500">
        Sent first in every chat, with any model. Projects add their own instructions after it, and each chat can add a system prompt of its own. Variables:{" "}
        <code>{"{{date}}"}</code>, <code>{"{{user.name}}"}</code> (set under General → You). HTML comments are notes for you and are not sent.
      </p>
      <FileEditor path="AGENTS.md" className="h-[34rem]" placeholder="e.g. Be concise. Prefer metric units. When unsure, say so." />
    </div>
  );
}
