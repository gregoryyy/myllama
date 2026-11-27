// SQLite storage via Node's built-in node:sqlite (no native build step). DESIGN.md §4.5, §6.6.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ContentPart, Conversation, MessageNode, UsageEvent } from "@myllama/core";
import { DATA_DIR } from "./config.ts";

const MIGRATIONS: string[] = [
  // v1
  `
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    project_id TEXT,
    root_id TEXT,
    active_leaf_id TEXT,
    branched_from TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX conversations_updated ON conversations(updated_at DESC);

  CREATE TABLE nodes (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES nodes(id),
    role TEXT NOT NULL,
    content TEXT NOT NULL,          -- JSON ContentPart[]
    model_ref TEXT,
    think TEXT,                     -- JSON
    usage TEXT,                     -- JSON Usage
    stop_reason TEXT,
    error TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX nodes_conversation ON nodes(conversation_id);
  CREATE INDEX nodes_parent ON nodes(parent_id);

  CREATE TABLE usage_events (
    id TEXT PRIMARY KEY,
    ts TEXT NOT NULL,
    conversation_id TEXT,
    node_id TEXT,
    project_id TEXT,
    document_id TEXT,
    provider TEXT NOT NULL,
    model_ref TEXT NOT NULL,
    kind TEXT NOT NULL,
    billing TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    reasoning_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    context_window INTEGER,
    context_used_at_send INTEGER,
    ttft_ms INTEGER,
    duration_ms INTEGER,
    output_tokens_per_sec REAL,
    cost_usd REAL,
    estimated INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX usage_ts ON usage_events(ts);
  CREATE INDEX usage_conversation ON usage_events(conversation_id);
  `,
];

export function newId(): string {
  return randomUUID();
}

export function now(): string {
  return new Date().toISOString();
}

type Row = Record<string, unknown>;

function json<T>(v: unknown): T | undefined {
  return typeof v === "string" ? (JSON.parse(v) as T) : undefined;
}

function toConversation(r: Row): Conversation {
  return {
    id: r.id as string,
    title: r.title as string,
    projectId: (r.project_id as string | null) ?? null,
    rootId: (r.root_id as string | null) ?? null,
    activeLeafId: (r.active_leaf_id as string | null) ?? null,
    branchedFrom: (r.branched_from as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

function toNode(r: Row): MessageNode {
  return {
    id: r.id as string,
    conversationId: r.conversation_id as string,
    parentId: (r.parent_id as string | null) ?? null,
    role: r.role as MessageNode["role"],
    content: json<ContentPart[]>(r.content) ?? [],
    modelRef: (r.model_ref as string | null) ?? undefined,
    think: json(r.think),
    usage: json(r.usage),
    stopReason: (r.stop_reason as MessageNode["stopReason"] | null) ?? undefined,
    error: (r.error as string | null) ?? undefined,
    createdAt: r.created_at as string,
  };
}

export class Store {
  readonly db: DatabaseSync;

  constructor(path = join(DATA_DIR, "myllama.db")) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    this.migrate();
  }

  private migrate(): void {
    const { user_version: version } = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.db.exec("BEGIN");
      try {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec("COMMIT");
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    }
  }

  // ----- conversations -----

  listConversations(): Conversation[] {
    return (this.db.prepare("SELECT * FROM conversations ORDER BY updated_at DESC").all() as Row[]).map(toConversation);
  }

  getConversation(id: string): Conversation | undefined {
    const r = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Row | undefined;
    return r ? toConversation(r) : undefined;
  }

  createConversation(title: string): Conversation {
    const t = now();
    const id = newId();
    this.db
      .prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(id, title, t, t);
    return this.getConversation(id)!;
  }

  updateConversation(id: string, patch: Partial<Pick<Conversation, "title" | "activeLeafId" | "rootId">>): Conversation | undefined {
    const cur = this.getConversation(id);
    if (!cur) return undefined;
    const next = { ...cur, ...patch };
    this.db
      .prepare("UPDATE conversations SET title = ?, active_leaf_id = ?, root_id = ?, updated_at = ? WHERE id = ?")
      .run(next.title, next.activeLeafId, next.rootId, now(), id);
    return this.getConversation(id);
  }

  deleteConversation(id: string): boolean {
    this.db.exec("BEGIN");
    try {
      // nodes reference each other via parent_id; clear those links before the cascade
      this.db.prepare("UPDATE nodes SET parent_id = NULL WHERE conversation_id = ?").run(id);
      this.db.prepare("DELETE FROM nodes WHERE conversation_id = ?").run(id);
      const res = this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
      this.db.exec("COMMIT");
      return Number(res.changes) > 0;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  // ----- nodes -----

  listNodes(conversationId: string): MessageNode[] {
    return (
      this.db.prepare("SELECT * FROM nodes WHERE conversation_id = ? ORDER BY created_at, rowid").all(conversationId) as Row[]
    ).map(toNode);
  }

  getNode(id: string): MessageNode | undefined {
    const r = this.db.prepare("SELECT * FROM nodes WHERE id = ?").get(id) as Row | undefined;
    return r ? toNode(r) : undefined;
  }

  insertNode(n: Omit<MessageNode, "id" | "createdAt">): MessageNode {
    const id = newId();
    this.db
      .prepare(
        `INSERT INTO nodes (id, conversation_id, parent_id, role, content, model_ref, think, usage, stop_reason, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        n.conversationId,
        n.parentId,
        n.role,
        JSON.stringify(n.content),
        n.modelRef ?? null,
        n.think === undefined ? null : JSON.stringify(n.think),
        n.usage ? JSON.stringify(n.usage) : null,
        n.stopReason ?? null,
        n.error ?? null,
        now(),
      );
    return this.getNode(id)!;
  }

  finishNode(id: string, patch: Pick<MessageNode, "content" | "usage" | "stopReason" | "error">): MessageNode {
    this.db
      .prepare("UPDATE nodes SET content = ?, usage = ?, stop_reason = ?, error = ? WHERE id = ?")
      .run(
        JSON.stringify(patch.content),
        patch.usage ? JSON.stringify(patch.usage) : null,
        patch.stopReason ?? null,
        patch.error ?? null,
        id,
      );
    return this.getNode(id)!;
  }

  // ----- usage -----

  insertUsage(e: Omit<UsageEvent, "id" | "ts">): void {
    this.db
      .prepare(
        `INSERT INTO usage_events (id, ts, conversation_id, node_id, project_id, document_id, provider, model_ref, kind, billing,
           input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens, context_window,
           context_used_at_send, ttft_ms, duration_ms, output_tokens_per_sec, cost_usd, estimated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId(),
        now(),
        e.conversationId ?? null,
        e.nodeId ?? null,
        e.projectId ?? null,
        e.documentId ?? null,
        e.provider,
        e.modelRef,
        e.kind,
        e.billing,
        e.inputTokens,
        e.outputTokens,
        e.reasoningTokens ?? null,
        e.cacheReadTokens ?? null,
        e.cacheWriteTokens ?? null,
        e.contextWindow ?? null,
        e.contextUsedAtSend ?? null,
        e.ttftMs ?? null,
        e.durationMs ?? null,
        e.outputTokensPerSec ?? null,
        e.costUsd ?? null,
        e.estimated ? 1 : 0,
      );
  }

  usageTotals(conversationId: string): { calls: number; inputTokens: number; outputTokens: number } {
    return this.db
      .prepare(
        `SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens
         FROM usage_events WHERE conversation_id = ?`,
      )
      .get(conversationId) as { calls: number; inputTokens: number; outputTokens: number };
  }
}
