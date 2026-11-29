// Memory in the browser: Settings → Memory, a project's memory in its settings, and /remember in a chat.
import { defineWebExtension, type ChatSlotProps } from "@myllama/extension-api/web";
import { onServerEvent } from "@myllama/ui/events";
import { FileEditor } from "@myllama/ui/host";
import { navigate } from "@myllama/ui/router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "./api.ts";
import { MemoryTab } from "./MemoryTab.tsx";

function Live() {
  const qc = useQueryClient();
  useEffect(
    () =>
      onServerEvent((ev) => {
        if (ev.type !== "memory_changed") return;
        void qc.invalidateQueries({ queryKey: ["memory"] });
        void qc.invalidateQueries({ queryKey: ["context"] });
      }),
    [qc],
  );
  return null;
}

function ProjectMemory({ path }: { projectId: string; path: string }) {
  const qc = useQueryClient();
  return (
    <section>
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="text-sm font-semibold">Memory</h2>
        <span className="text-xs text-neutral-500">
          sent with this project's chats, after your own memory (Settings → Memory); <code>/remember</code> in a project chat adds here
        </span>
      </div>
      <FileEditor
        key={`${path}/memory.md`}
        path={`${path}/memory.md`}
        className="h-48"
        placeholder={"- The client prefers British spelling\n- Budget is €2,000"}
        onSaved={() => void qc.invalidateQueries({ queryKey: ["memory"] })}
      />
    </section>
  );
}

/** /remember: one line into memory (a project chat's goes to the project's memory). */
function useMemoryChat(p: ChatSlotProps) {
  const qc = useQueryClient();
  return {
    commands: {
      remember: (text: string) => {
        if (!text.trim()) return navigate("/settings/memory");
        const pid = p.projectId;
        void api
          .remember(text.trim(), pid)
          .then((r) => {
            if (!r.enabled) p.notify("Saved, but memory is turned off (Settings → Memory), so chats don't get it.", "error");
            else p.notify(r.added ? `Remembered${pid ? " for this project" : ""}: ${text.trim()}` : `Already remembered: ${text.trim()}`);
            void qc.invalidateQueries({ queryKey: ["context"] });
          })
          .catch((err: Error) => p.notify(`Couldn't remember that: ${err.message}`, "error"));
      },
    },
  };
}

export default defineWebExtension({
  settingsTabs: [{ id: "memory", label: "Memory", after: "prompt", Component: MemoryTab }],
  App: Live,
  projectSection: ProjectMemory,
  useChat: useMemoryChat,
});
