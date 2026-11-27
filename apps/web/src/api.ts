import type {
  AppInfo,
  BranchBody,
  Conversation,
  ConversationDetail,
  EditBody,
  ModelInfo,
  RetryBody,
  SendMessageBody,
  ServerChatEvent,
} from "@myllama/core";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const api = {
  info: () => request<AppInfo>("/api/info"),
  models: (refresh = false) => request<ModelInfo[]>(`/api/models${refresh ? "?refresh=1" : ""}`),
  conversations: () => request<Conversation[]>("/api/conversations"),
  conversation: (id: string) => request<ConversationDetail>(`/api/conversations/${id}`),
  patchConversation: (id: string, patch: { title?: string; activeLeafId?: string }) =>
    request<Conversation>(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }),
  deleteConversation: (id: string) => request<void>(`/api/conversations/${id}`, { method: "DELETE" }),
  branch: (nodeId: string, body: BranchBody) =>
    request<Conversation>(`/api/nodes/${nodeId}/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
};

export type StreamRequest =
  | { kind: "send"; body: SendMessageBody }
  | { kind: "edit"; nodeId: string; body: EditBody }
  | { kind: "retry"; nodeId: string; body: RetryBody };

function streamUrl(req: StreamRequest): string {
  return req.kind === "send" ? "/api/messages" : `/api/nodes/${req.nodeId}/${req.kind}`;
}

/** POST a chat request and yield its SSE events. */
export async function* streamChat(req: StreamRequest, signal: AbortSignal): AsyncGenerator<ServerChatEvent> {
  const res = await fetch(streamUrl(req), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req.body),
    signal,
  });
  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(err?.error ?? `HTTP ${res.status}`, res.status);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let sep: number;
    while ((sep = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const data = frame
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) yield JSON.parse(data) as ServerChatEvent;
    }
  }
}
