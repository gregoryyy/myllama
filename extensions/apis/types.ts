// The apis extension's types (M34, M46), shared by its server and web parts.
import type { ToolPolicy } from "@myllama/core";

/** An API whose operations become tools (GET /api/apis). */
export interface ApiInfo {
  name: string;
  /** the spec's title */
  title: string;
  spec: string;
  baseUrl: string | null;
  auth: "none" | "bearer" | "header" | "query";
  /** the key is stored (or none is needed) */
  keySet: boolean;
  enabled: boolean;
  /** calls to this Mac or the local network run without asking (M28) */
  local?: boolean;
  status: "ready" | "error" | "off" | "loading";
  error?: string;
  operations: Array<{
    id: string;
    tool: string;
    method: string;
    path: string;
    summary: string;
    chosen: boolean;
    policy: ToolPolicy;
    tested?: string | null;
    stale?: boolean;
  }>;
  /** an API the model learned in a chat (M46), not added by hand */
  learned?: ApiLearned;
}

/** How a learned API stands (M46): drafted in a chat, waiting in the memory inbox, kept, out of date, or turned down. */
export type ApiLearnedStatus = "draft" | "pending" | "accepted" | "stale" | "rejected";

export interface ApiLearned {
  status: ApiLearnedStatus;
  /** what it is for, in a line */
  summary: string | null;
  /** the documentation it was learned from */
  docs: string[];
  /** where a key is made (when it needs one) */
  keyUrl: string | null;
  /** the chat that learned it */
  conversationId: string | null;
  /** when it was first accepted (its tools are offered in other chats from then on) */
  accepted: string | null;
  /** the spec's version: 1, then one more each time the model learns it again */
  version: number;
}
