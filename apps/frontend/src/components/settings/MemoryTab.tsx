// Settings → Memory: the switch, and ~/.myllama/memory.md in the editor. Projects keep their own
// memory.md (on the project's settings page).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api.ts";
import { FileEditor } from "../canvas/FileEditor.tsx";
import { Switch } from "../ui/ui.tsx";

export function MemoryTab() {
  const qc = useQueryClient();
  const memory = useQuery({ queryKey: ["memory", null], queryFn: () => api.memory() });
  const [error, setError] = useState<string | null>(null);
  const on = memory.data?.enabled ?? true;
  const toggle = async (v: boolean) => {
    setError(null);
    try {
      qc.setQueryData(["settings"], await api.patchSettings("config", [{ path: ["memory", "enabled"], value: v }]));
      void qc.invalidateQueries({ queryKey: ["memory"] });
      void qc.invalidateQueries({ queryKey: ["context"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-3">
        <Switch className="mt-0.5" on={on} onChange={(v) => void toggle(v)} label="Use memory" />
        <div className="text-sm">
          <div className="font-medium">Use memory</div>
          <p className="text-neutral-500">
            Every chat gets the lines below as its own part of the context (shown as Memory in the meter). Models that call tools can add to it with
            <code className="mx-1">remember</code>
            when you ask them to remember something; you see a “Remembered” row in the answer. In the composer, <code>/remember text</code> adds a line
            yourself (in a project's chat, to the project's memory). Turned off, nothing is sent and nothing is added.
          </p>
        </div>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <p className="text-xs text-neutral-500">
        One thing per line. It goes to every model you chat with, including online ones (masked like the rest when a chat masks names). Projects have their own
        memory on their settings page.
      </p>
      <FileEditor
        path="memory.md"
        className="h-[28rem]"
        placeholder={"- Prefers metric units\n- Works as a data engineer in Freiburg\n- Wants answers short, with sources"}
        onSaved={() => {
          void qc.invalidateQueries({ queryKey: ["memory"] });
          void qc.invalidateQueries({ queryKey: ["context"] });
        }}
      />
    </div>
  );
}
