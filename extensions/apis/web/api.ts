// The APIs extension's endpoints (/api/ext/apis) and the tool policy it sets.
import type { ToolInfo, ToolPolicy } from "@myllama/core";
import type { ApiInfo } from "../types.ts";
import { json, request } from "@myllama/ui/request";

type View = { file: string; error: string | null; apis: ApiInfo[] };
const base = "/api/ext/apis";
const named = (name: string) => `${base}/${encodeURIComponent(name)}`;

export const api = {
  apis: () => request<View>(base),
  saveApi: (body: { name: string; spec: string; baseUrl?: string | null; auth?: { type: ApiInfo["auth"]; name?: string }; key?: string }) =>
    request<View>(base, json("POST", body)),
  chooseApiOperations: (name: string, operations: string[]) => request<View>(`${named(name)}/operations`, json("PUT", { operations })),
  setApiEnabled: (name: string, enabled: boolean) => request<View>(`${named(name)}/enabled`, json("PUT", { enabled })),
  setApiLocal: (name: string, local: boolean) => request<View>(`${named(name)}/local`, json("PUT", { local })),
  reloadApi: (name: string) => request<View>(`${named(name)}/reload`, { method: "POST" }),
  deleteApi: (name: string) => request<View>(named(name), { method: "DELETE" }),
  setToolPolicy: (name: string, policy: ToolPolicy) => request<ToolInfo[]>(`/api/tools/${name}/policy`, json("PUT", { policy })),
};
