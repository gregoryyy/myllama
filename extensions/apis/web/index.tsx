// API tools in the browser: Settings → APIs, and the lists that follow live changes.
import { defineWebExtension } from "@myllama/extension-api/web";
import { onServerEvent } from "@myllama/ui/events";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApisTab } from "./ApisTab.tsx";

function Live() {
  const qc = useQueryClient();
  useEffect(
    () =>
      onServerEvent((ev) => {
        if (ev.type !== "apis_changed") return;
        void qc.invalidateQueries({ queryKey: ["apis"] });
        void qc.invalidateQueries({ queryKey: ["tools"] });
      }),
    [qc],
  );
  return null;
}

export default defineWebExtension({
  settingsTabs: [{ id: "apis", label: "APIs", after: "mcp", Component: ApisTab }],
  App: Live,
});
