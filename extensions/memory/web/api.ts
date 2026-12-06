// The memory extension's endpoints (/api/ext/memory) and the setting that turns memory on.
import type { MemoryView, SettingsOp, SettingsView } from "@myllama/core";
import { json, request } from "@myllama/ui/request";

export const api = {
  memory: (projectId?: string | null) => request<MemoryView>(`/api/ext/memory${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  remember: (text: string, projectId?: string | null) =>
    request<MemoryView & { added: boolean }>("/api/ext/memory", json("POST", { text, projectId: projectId ?? null })),
  patchSettings: (ops: SettingsOp[]) => request<SettingsView>("/api/settings/config", json("PATCH", { ops })),
};
