// Rows to objects (conversations, messages), ids and times, and FTS5 queries.
import { randomUUID } from "node:crypto";
import { CHAT_COLORS, type AgentSettings, type ChatColor, type ContentPart, type Conversation, type MessageNode } from "@myllama/core";

export function newId(): string {
  return randomUUID();
}

export function now(): string {
  return new Date().toISOString();
}

export type Row = Record<string, unknown>;

export function json<T>(v: unknown): T | undefined {
  return typeof v === "string" ? (JSON.parse(v) as T) : undefined;
}

export function toConversation(r: Row): Conversation {
  return {
    id: r.id as string,
    title: r.title as string,
    projectId: (r.project_id as string | null) ?? null,
    systemPrompt: (r.system_prompt as string | null) ?? null,
    openDocuments: json<string[]>(r.open_documents) ?? [],
    agent: json<AgentSettings>(r.agent) ?? null,
    pseudonymize: r.pseudonymize === null || r.pseudonymize === undefined ? null : r.pseudonymize === 1,
    mask: r.mask === null || r.mask === undefined ? null : r.mask === 1,
    library: r.library === null || r.library === undefined ? null : r.library === 1,
    libraryFolders: typeof r.library_folders === "string" ? (JSON.parse(r.library_folders) as string[]) : null,
    retrieval: r.retrieval === "eager" || r.retrieval === "lazy" || r.retrieval === "hybrid" ? r.retrieval : null,
    tags: json<string[]>(r.tags) ?? [],
    color: (CHAT_COLORS as readonly string[]).includes(r.color as string) ? (r.color as ChatColor) : null,
    rootId: (r.root_id as string | null) ?? null,
    activeLeafId: (r.active_leaf_id as string | null) ?? null,
    branchedFrom: (r.branched_from as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

/** Words of a search as an FTS5 query: every word must occur; the last may be the start of a word. */
export function ftsQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}]+/gu);
  if (!words?.length) return null;
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
}

export function toNode(r: Row): MessageNode {
  return {
    id: r.id as string,
    conversationId: r.conversation_id as string,
    parentId: (r.parent_id as string | null) ?? null,
    role: r.role as MessageNode["role"],
    content: json<ContentPart[]>(r.content) ?? [],
    modelRef: (r.model_ref as string | null) ?? undefined,
    effort: (r.effort as MessageNode["effort"] | null) ?? undefined,
    providerState: json(r.provider_state),
    params: json(r.params),
    starredAt: (r.starred_at as string | null) ?? undefined,
    kept: r.kept === 1 ? true : undefined,
    contextEstimate: (r.context_estimate as number | null) ?? undefined,
    contextPredicted: (r.context_predicted as number | null) ?? undefined,
    think: json(r.think),
    usage: json(r.usage),
    stopReason: (r.stop_reason as MessageNode["stopReason"] | null) ?? undefined,
    error: (r.error as string | null) ?? undefined,
    createdAt: r.created_at as string,
  };
}

