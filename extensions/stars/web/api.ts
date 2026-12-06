// The stars extension's endpoints (/api/ext/stars), and the projects the Starred page names.
import type { MessageNode, ProjectSummary } from "@myllama/core";
import type { StarredAnswer } from "../types.ts";
import { json, request } from "@myllama/ui/request";

export const api = {
  starred: () => request<StarredAnswer[]>("/api/ext/stars"),
  starNode: (nodeId: string, starred: boolean) => request<MessageNode>(`/api/ext/stars/nodes/${nodeId}`, json("PUT", { starred })),
  projects: () => request<ProjectSummary[]>("/api/projects"),
};
