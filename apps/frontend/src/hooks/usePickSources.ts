// What @ and / offer in the composer (M32): skills, the ready MCP servers' resources and prompts,
// and the project's documents you @-mention.
import type { McpStatus } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api.ts";
import type { PickSources } from "../components/chat/ComposerPicker.tsx";

export function usePickSources(
  projectId: string | null | undefined,
  skills: Array<{ name: string; description: string; enabled: boolean }> | undefined,
): PickSources {
  const mcp = useQuery<McpStatus>({ queryKey: ["mcp"], queryFn: api.mcp, staleTime: 30_000 });
  const docs = useQuery({ queryKey: ["projectDocs", projectId], queryFn: () => api.projectDocs(projectId!), enabled: !!projectId, staleTime: 60_000 });
  const ready = (mcp.data?.servers ?? []).filter((s) => s.status === "ready");
  return {
    skills: skills?.filter((s) => s.enabled),
    resources: ready.flatMap((s) => (s.resources ?? []).map((r) => ({ server: s.name, uri: r.uri, name: r.name, description: r.description }))),
    prompts: ready.flatMap((s) => (s.prompts ?? []).map((p) => ({ ...p, server: s.name }))),
    docs: (docs.data ?? []).filter((d) => d.context === "manual").map((d) => ({ stem: d.file.replace(/\.[^.]+$/, ""), title: d.title })),
  };
}
