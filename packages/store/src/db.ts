// SQLite storage via Node's built-in node:sqlite (no native build step). DESIGN.md §4.5, §6.6.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as sqliteVec from "sqlite-vec";
import { plainText } from "@myllama/common/plainText";
import { CHAT_COLORS, type AgentSettings, type Annotation, type ChatColor, type ChatSearchResult, type ContentPart, type Conversation, type MessageNode, type UsageEvent } from "@myllama/core";
import { DATA_DIR } from "@myllama/common/paths";

/** A message's text for the search index (its text parts), selected as (text, node_id, conversation_id). */
const NODE_TEXT_SELECT = `SELECT t, id, conversation_id FROM (SELECT n.id, n.conversation_id, n.role,
  (SELECT group_concat(json_extract(j.value, '$.text'), char(10)) FROM json_each(n.content) j WHERE json_extract(j.value, '$.type') = 'text') AS t
  FROM nodes n) n`;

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
  // v2: branches share ancestor nodes with their origin, so a conversation other chats depend on
  // is soft-deleted (hidden) and purged once nothing references its nodes any more.
  `
  ALTER TABLE conversations ADD COLUMN deleted_at TEXT;
  CREATE INDEX conversations_branched_from ON conversations(branched_from);
  `,
  // v3: one effort level per answer replaces the think flag (old rows keep theirs)
  `
  ALTER TABLE nodes ADD COLUMN effort TEXT;
  `,
  // v4: opaque provider state per answer (e.g. the Claude Code session to resume from)
  `
  ALTER TABLE nodes ADD COLUMN provider_state TEXT;
  `,
  // v5 (M4): chat-level system prompt; the meter's estimate of what each answer was sent, to compare
  // with the provider's reported input tokens; per-model correction of the heuristic; file versions.
  `
  ALTER TABLE conversations ADD COLUMN system_prompt TEXT;
  CREATE INDEX conversations_project ON conversations(project_id);
  ALTER TABLE nodes ADD COLUMN context_estimate INTEGER;  -- heuristic count of what was sent
  ALTER TABLE nodes ADD COLUMN context_predicted INTEGER; -- what the meter showed (exact or calibrated)
  CREATE TABLE token_calibration (
    model_ref TEXT PRIMARY KEY,
    ratio REAL NOT NULL,          -- provider tokens per heuristic token
    offset REAL NOT NULL DEFAULT 0, -- fixed per-request tokens (chat template, hidden system text)
    samples INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE file_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL,
    ts TEXT NOT NULL,
    hash TEXT NOT NULL,
    text TEXT NOT NULL
  );
  CREATE INDEX file_versions_path ON file_versions(path, id);
  `,
  // v6 (M5): canvas documents with versions; which documents a chat has open
  `
  CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    type TEXT NOT NULL,
    language TEXT,
    conversation_id TEXT,
    project_id TEXT,
    path TEXT,
    current_version_id TEXT,
    model_seen_version_id TEXT,   -- last version the model was sent (for "the user edited since")
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX documents_conversation ON documents(conversation_id);
  CREATE TABLE document_versions (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    parent_version_id TEXT,
    number INTEGER NOT NULL,
    content TEXT NOT NULL,
    author TEXT NOT NULL,         -- user | model
    node_id TEXT,                 -- model: the answer; user: the leaf it was edited on
    model_ref TEXT,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX document_versions_doc ON document_versions(document_id, number);
  ALTER TABLE conversations ADD COLUMN open_documents TEXT;
  `,
  // v7 (M6): context composition at send, for the growth chart; indexes for the Stats page
  `
  ALTER TABLE usage_events ADD COLUMN segments TEXT;
  CREATE INDEX usage_node ON usage_events(node_id);
  CREATE INDEX usage_model ON usage_events(model_ref);
  `,
  // v8 (M8): uploaded files, stored once per content
  `
  CREATE TABLE uploads (
    sha TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    kind TEXT NOT NULL,           -- image | document
    status TEXT NOT NULL,         -- pending | ready | error
    extractor TEXT,
    pages INTEGER,
    tables INTEGER,
    tokens INTEGER,
    quality TEXT,
    title TEXT,
    error TEXT,
    created_at TEXT NOT NULL
  );
  `,
  // v9 (M9): the library index. Vectors live in library_vec (sqlite-vec), created by the indexer
  // with the embedding model's dimensions; library_meta records which model built it.
  `
  CREATE TABLE library_files (
    id INTEGER PRIMARY KEY,
    root TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,      -- absolute
    rel TEXT NOT NULL,              -- relative to the root
    size INTEGER NOT NULL,
    mtime REAL NOT NULL,
    sha TEXT,
    status TEXT NOT NULL,           -- pending | indexed | error
    error TEXT,
    title TEXT,
    pages INTEGER,
    chunks INTEGER,
    extractor TEXT,
    indexed_at TEXT
  );
  CREATE INDEX library_files_root ON library_files(root);
  CREATE TABLE library_chunks (
    id INTEGER PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES library_files(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    page_from INTEGER,
    page_to INTEGER,
    heading TEXT,
    text TEXT NOT NULL,
    tokens INTEGER NOT NULL
  );
  CREATE INDEX library_chunks_file ON library_chunks(file_id, ord);
  CREATE VIRTUAL TABLE library_fts USING fts5(text, heading, title, tokenize = 'porter unicode61 remove_diacritics 2');
  CREATE TABLE library_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // v10 (M10): when each skill was last loaded
  `
  CREATE TABLE skill_usage (name TEXT PRIMARY KEY, uses INTEGER NOT NULL, last_used TEXT NOT NULL);
  `,
  // v11 (M11): agent mode per chat ({ cwd, approvals } as JSON)
  `
  ALTER TABLE conversations ADD COLUMN agent TEXT;
  `,
  // v12 (M12): deep research jobs (resumable: input and the last checkpoint)
  `
  CREATE TABLE research_jobs (
    node_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    model_ref TEXT NOT NULL,
    input TEXT NOT NULL,
    checkpoint TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // v13: Claude Code / Codex calibrations were learned from usage summed over several model calls
  // (agent runs, tool use) and mixed agent mode in: start them over
  `
  DELETE FROM token_calibration WHERE model_ref LIKE 'claude-code:%' OR model_ref LIKE 'codex:%';
  `,
  // v14: pseudonymization per chat (NULL: the project's default)
  `
  ALTER TABLE conversations ADD COLUMN pseudonymize INTEGER;
  `,
  // v15: values masked by pattern (emails, phone numbers…) keep their placeholder
  `
  CREATE TABLE masked_values (placeholder TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL);
  `,
  // v16: masking identifiers gets its own switch; chats that pseudonymized also masked until now
  `
  ALTER TABLE conversations ADD COLUMN mask INTEGER;
  UPDATE conversations SET mask = pseudonymize;
  `,
  // v17: the library is a chat's setting (NULL: the project's default); how each answer was made
  `
  ALTER TABLE conversations ADD COLUMN library INTEGER;
  ALTER TABLE nodes ADD COLUMN params TEXT;
  `,
  // v18: starred (bookmarked) answers
  `
  ALTER TABLE nodes ADD COLUMN starred_at TEXT;
  CREATE INDEX nodes_starred ON nodes (starred_at) WHERE starred_at IS NOT NULL;
  `,
  // v19: search across chats: the text of every message, by keyword
  `
  CREATE VIRTUAL TABLE nodes_fts USING fts5(text, node_id UNINDEXED, conversation_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
  INSERT INTO nodes_fts (text, node_id, conversation_id) ${NODE_TEXT_SELECT} WHERE n.role IN ('user', 'assistant') AND t <> '';
  `,
  // v20: names found by detection in chats that mask names (not on the list), with their placeholders
  `
  CREATE TABLE found_names (
    key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    placeholder TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'auto',
    conversation_id TEXT,
    found_at TEXT NOT NULL,
    reviewed INTEGER NOT NULL DEFAULT 0,
    engine TEXT NOT NULL DEFAULT ''
  );
  `,
  // v21 (M21): messages kept word for word through compaction; how a chat gets its documents
  `
  ALTER TABLE nodes ADD COLUMN kept INTEGER;
  ALTER TABLE conversations ADD COLUMN retrieval TEXT;
  `,
  // v22 (M21): a chat's scratch store (fetched pages, notes), outside the context until read
  `
  CREATE TABLE scratch (
    id INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    source TEXT,
    text TEXT NOT NULL,
    tokens INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX scratch_conversation ON scratch (conversation_id);
  CREATE VIRTUAL TABLE scratch_fts USING fts5(title, text, tokenize = 'unicode61 remove_diacritics 2');
  `,
  // v23 (M23): highlights with notes and tags; a chat's tags and colour
  `
  CREATE TABLE annotations (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    quote TEXT NOT NULL,
    occurrence INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT 'yellow',
    tags TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX annotations_conversation ON annotations (conversation_id);
  CREATE VIRTUAL TABLE annotations_fts USING fts5(quote, note, tags, annotation_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
  ALTER TABLE conversations ADD COLUMN tags TEXT;
  ALTER TABLE conversations ADD COLUMN color TEXT;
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
    systemPrompt: (r.system_prompt as string | null) ?? null,
    openDocuments: json<string[]>(r.open_documents) ?? [],
    agent: json<AgentSettings>(r.agent) ?? null,
    pseudonymize: r.pseudonymize === null || r.pseudonymize === undefined ? null : r.pseudonymize === 1,
    mask: r.mask === null || r.mask === undefined ? null : r.mask === 1,
    library: r.library === null || r.library === undefined ? null : r.library === 1,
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

function toNode(r: Row): MessageNode {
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

export class Store {
  readonly db: DatabaseSync;
  /** cost of an API call at today's prices (set by the server; snapshotted into each row) */
  pricer: ((e: Omit<UsageEvent, "id" | "ts">) => number | null) | null = null;

  /** sqlite-vec is loaded (vector search for the library); without it search is keyword-only */
  readonly vec: boolean;

  constructor(path = join(DATA_DIR, "myllama.db")) {
    this.db = new DatabaseSync(path, { allowExtension: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
    let vec = false;
    try {
      this.db.loadExtension(sqliteVec.getLoadablePath());
      vec = true;
    } catch {
      /* no prebuilt sqlite-vec for this platform */
    }
    this.vec = vec;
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
    return (
      this.db.prepare("SELECT * FROM conversations WHERE deleted_at IS NULL ORDER BY updated_at DESC").all() as Row[]
    ).map(toConversation);
  }

  getConversation(id: string, opts: { includeDeleted?: boolean } = {}): Conversation | undefined {
    const r = this.db
      .prepare(`SELECT * FROM conversations WHERE id = ? ${opts.includeDeleted ? "" : "AND deleted_at IS NULL"}`)
      .get(id) as Row | undefined;
    return r ? toConversation(r) : undefined;
  }

  createConversation(
    title: string,
    opts: { branchedFrom?: string; rootId?: string; activeLeafId?: string; projectId?: string | null; systemPrompt?: string | null; agent?: AgentSettings | null; pseudonymize?: boolean | null; mask?: boolean | null; library?: boolean | null } = {},
  ): Conversation {
    const t = now();
    const id = newId();
    this.db
      .prepare(
        `INSERT INTO conversations (id, title, branched_from, root_id, active_leaf_id, project_id, system_prompt, agent, pseudonymize, mask, library, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        title,
        opts.branchedFrom ?? null,
        opts.rootId ?? null,
        opts.activeLeafId ?? null,
        opts.projectId ?? null,
        opts.systemPrompt ?? null,
        opts.agent ? JSON.stringify(opts.agent) : null,
        opts.pseudonymize === undefined || opts.pseudonymize === null ? null : opts.pseudonymize ? 1 : 0,
        opts.mask === undefined || opts.mask === null ? null : opts.mask ? 1 : 0,
        opts.library === undefined || opts.library === null ? null : opts.library ? 1 : 0,
        t,
        t,
      );
    return this.getConversation(id)!;
  }

  /** Branch at `nodeId`: a new conversation whose history is the path up to that node (shared, not copied). */
  branchConversation(nodeId: string, title: string, from?: Conversation): Conversation {
    const path = this.ancestors(nodeId);
    // a branch stays in its project and keeps its chat-level system prompt
    return this.createConversation(title, {
      branchedFrom: nodeId,
      rootId: path[0]?.id,
      activeLeafId: nodeId,
      projectId: from?.projectId ?? null,
      systemPrompt: from?.systemPrompt ?? null,
      agent: from?.agent ?? null,
      pseudonymize: from?.pseudonymize ?? null,
      mask: from?.mask ?? null,
      library: from?.library ?? null,
    });
  }

  /** Detach chats from a project that was removed. */
  clearProject(projectId: string): void {
    this.db.prepare("UPDATE conversations SET project_id = NULL WHERE project_id = ?").run(projectId);
  }

  /** Path root → nodeId, following parent links across conversations. */
  ancestors(nodeId: string): MessageNode[] {
    return (
      this.db
        .prepare(
          `WITH RECURSIVE anc(id, depth) AS (
             SELECT ?, 0
             UNION ALL
             SELECT n.parent_id, anc.depth + 1 FROM nodes n JOIN anc ON n.id = anc.id WHERE n.parent_id IS NOT NULL
           )
           SELECT nodes.* FROM nodes JOIN anc ON nodes.id = anc.id ORDER BY anc.depth DESC`,
        )
        .all(nodeId) as Row[]
    ).map(toNode);
  }

  /** Own nodes plus, for a branch, the ancestor path of the branch point. */
  visibleNodes(conv: Conversation): MessageNode[] {
    const own = this.listNodes(conv.id);
    if (!conv.branchedFrom) return own;
    const ownIds = new Set(own.map((n) => n.id));
    return [...this.ancestors(conv.branchedFrom).filter((n) => !ownIds.has(n.id)), ...own];
  }

  isVisible(conv: Conversation, nodeId: string): boolean {
    const n = this.getNode(nodeId);
    if (!n) return false;
    if (n.conversationId === conv.id) return true;
    return !!conv.branchedFrom && this.ancestors(conv.branchedFrom).some((a) => a.id === nodeId);
  }

  /** Conversations (other than itself) branched from one of this conversation's nodes. */
  private dependentCount(id: string): number {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM conversations c JOIN nodes n ON c.branched_from = n.id
         WHERE n.conversation_id = ? AND c.id != ?`,
      )
      .get(id, id) as { n: number };
    return r.n;
  }

  /** `touch: false` keeps updated_at (e.g. switching between versions isn't new activity). */
  updateConversation(
    id: string,
    patch: Partial<Pick<Conversation, "title" | "activeLeafId" | "rootId" | "projectId" | "systemPrompt" | "openDocuments" | "agent" | "pseudonymize" | "mask" | "library" | "retrieval" | "tags" | "color">>,
    opts: { touch?: boolean } = {},
  ): Conversation | undefined {
    const cur = this.getConversation(id);
    if (!cur) return undefined;
    // undefined: keep; null clears projectId / systemPrompt
    const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const next = { ...cur, ...defined };
    this.db
      .prepare(
        "UPDATE conversations SET title = ?, active_leaf_id = ?, root_id = ?, project_id = ?, system_prompt = ?, open_documents = ?, agent = ?, pseudonymize = ?, mask = ?, library = ?, retrieval = ?, tags = ?, color = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        next.title,
        next.activeLeafId,
        next.rootId,
        next.projectId ?? null,
        next.systemPrompt || null,
        next.openDocuments?.length ? JSON.stringify(next.openDocuments) : null,
        next.agent ? JSON.stringify(next.agent) : null,
        next.pseudonymize === undefined || next.pseudonymize === null ? null : next.pseudonymize ? 1 : 0,
        next.mask === undefined || next.mask === null ? null : next.mask ? 1 : 0,
        next.library === undefined || next.library === null ? null : next.library ? 1 : 0,
        next.retrieval ?? null,
        next.tags?.length ? JSON.stringify(next.tags) : null,
        next.color ?? null,
        opts.touch === false ? cur.updatedAt : now(),
        id,
      );
    return this.getConversation(id);
  }

  /**
   * Delete a conversation. If branches still use its nodes, it is only hidden (soft-deleted) and is
   * purged later, when its last dependent goes. Purging cascades up the chain of origins.
   */
  deleteConversation(id: string): boolean {
    const conv = this.getConversation(id);
    if (!conv) return false;
    this.db.exec("BEGIN");
    try {
      this.removeOrHide(id);
      this.db.exec("COMMIT");
      return true;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private removeOrHide(id: string): void {
    if (this.dependentCount(id) > 0) {
      this.db.prepare("UPDATE conversations SET deleted_at = ? WHERE id = ?").run(now(), id);
      return;
    }
    const conv = this.getConversation(id, { includeDeleted: true });
    const originId = conv?.branchedFrom ? this.getNode(conv.branchedFrom)?.conversationId : undefined;
    // nodes reference each other via parent_id; clear those links before deleting
    this.db.prepare("UPDATE nodes SET parent_id = NULL WHERE conversation_id = ?").run(id);
    this.db.prepare("DELETE FROM nodes WHERE conversation_id = ?").run(id);
    this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    if (originId && originId !== id) {
      const origin = this.getConversation(originId, { includeDeleted: true });
      if (origin && this.isDeleted(originId)) this.removeOrHide(originId);
    }
  }

  private isDeleted(id: string): boolean {
    const r = this.db.prepare("SELECT deleted_at FROM conversations WHERE id = ?").get(id) as { deleted_at: string | null } | undefined;
    return !!r?.deleted_at;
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
        `INSERT INTO nodes (id, conversation_id, parent_id, role, content, model_ref, effort, think, usage, stop_reason, error, params, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        n.conversationId,
        n.parentId,
        n.role,
        JSON.stringify(n.content),
        n.modelRef ?? null,
        n.effort ?? null,
        n.think === undefined ? null : JSON.stringify(n.think),
        n.usage ? JSON.stringify(n.usage) : null,
        n.stopReason ?? null,
        n.error ?? null,
        n.params ? JSON.stringify(n.params) : null,
        now(),
      );
    this.indexNode(id);
    return this.getNode(id)!;
  }

  /** Keep a message's text in the search index (after it was written or changed). */
  private indexNode(id: string): void {
    this.db.prepare("DELETE FROM nodes_fts WHERE node_id = ?").run(id);
    this.db.prepare(`INSERT INTO nodes_fts (text, node_id, conversation_id) ${NODE_TEXT_SELECT} WHERE n.id = ? AND n.role IN ('user', 'assistant') AND t <> ''`).run(id);
  }

  /**
   * Chats whose messages (or titles) contain every word of `q`, best match first, each shown in a live
   * chat (its own, or a branch that still shows it after the original was deleted).
   */
  searchChats(q: string, limit = 30): ChatSearchResult[] {
    const match = ftsQuery(q);
    if (!match) return [];
    const rows = this.db
      .prepare(
        `SELECT node_id, conversation_id, snippet(nodes_fts, 0, char(1), char(2), '…', 16) AS snip, bm25(nodes_fts) AS rank
         FROM nodes_fts WHERE nodes_fts MATCH ? ORDER BY rank LIMIT 400`,
      )
      .all(match) as Array<{ node_id: string; conversation_id: string; snip: string; rank: number }>;
    const live = this.listConversations();
    const byId = new Map(live.map((c) => [c.id, c]));
    const branches = live.filter((c) => c.branchedFrom);
    const words = (q.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase());
    const titleHit = (t: string) => words.every((w) => t.toLowerCase().includes(w));
    const out = new Map<string, ChatSearchResult & { score: number }>();
    for (const r of rows) {
      const node = this.getNode(r.node_id);
      if (!node || (node.role !== "user" && node.role !== "assistant")) continue;
      const conv = byId.get(r.conversation_id) ?? branches.find((b) => this.isVisible(b, node.id));
      if (!conv) continue;
      let entry = out.get(conv.id);
      if (!entry) {
        const titleMatch = titleHit(conv.title);
        entry = { conversation: { id: conv.id, title: conv.title, projectId: conv.projectId ?? null, updatedAt: conv.updatedAt }, titleMatch, hits: [], score: r.rank - (titleMatch ? 5 : 0) };
        out.set(conv.id, entry);
      }
      if (entry.hits.length < 3) entry.hits.push({ nodeId: node.id, role: node.role, snippet: plainText(r.snip).replace(/\s+/g, " ").trim(), createdAt: node.createdAt });
    }
    // highlights: their quote, note and tags (M23)
    const noteRows = this.db
      .prepare(`SELECT annotation_id, snippet(annotations_fts, 1, char(1), char(2), '…', 16) AS snip, quote, bm25(annotations_fts) AS rank FROM annotations_fts WHERE annotations_fts MATCH ? ORDER BY rank LIMIT 200`)
      .all(match) as Array<{ annotation_id: string; snip: string; quote: string; rank: number }>;
    for (const r of noteRows) {
      const a = this.annotation(r.annotation_id);
      const conv = a ? byId.get(a.conversationId) : undefined;
      if (!a || !conv) continue;
      let entry = out.get(conv.id);
      if (!entry) {
        entry = { conversation: { id: conv.id, title: conv.title, projectId: conv.projectId ?? null, updatedAt: conv.updatedAt }, titleMatch: titleHit(conv.title), hits: [], score: r.rank - 1 };
        out.set(conv.id, entry);
      }
      // notes first: you wrote them
      const snippet = `“${a.quote.length > 80 ? `${a.quote.slice(0, 77)}…` : a.quote}”${a.note ? ` — ${r.snip.includes("\u0001") ? r.snip : a.note}` : ""}`;
      if (!entry.hits.some((h) => h.annotationId === a.id)) entry.hits.unshift({ nodeId: a.nodeId, role: "note", snippet: snippet.replace(/\s+/g, " ").trim(), createdAt: a.createdAt, annotationId: a.id });
      entry.hits = entry.hits.slice(0, 4);
      entry.score = Math.min(entry.score, r.rank - 1);
    }
    // chats tagged with a searched word (M23)
    for (const c of live) {
      const tagMatch = (c.tags ?? []).filter((t) => words.some((w) => t.toLowerCase() === w || t.toLowerCase().startsWith(w)));
      if (!tagMatch.length) continue;
      const entry = out.get(c.id) ?? { conversation: { id: c.id, title: c.title, projectId: c.projectId ?? null, updatedAt: c.updatedAt }, titleMatch: titleHit(c.title), hits: [], score: -2 };
      entry.tagMatch = tagMatch;
      entry.score = Math.min(entry.score, -2);
      out.set(c.id, entry);
    }
    // chats that match only by title
    for (const c of live) if (!out.has(c.id) && titleHit(c.title)) out.set(c.id, { conversation: { id: c.id, title: c.title, projectId: c.projectId ?? null, updatedAt: c.updatedAt }, titleMatch: true, hits: [], score: 0 });
    return [...out.values()]
      .sort((a, b) => a.score - b.score)
      .slice(0, limit)
      .map(({ score: _s, ...r }) => r);
  }

  // ---------- annotations (M23): highlights with notes and tags

  private toAnnotation(r: Record<string, unknown>): Annotation {
    return {
      id: r.id as string,
      conversationId: r.conversation_id as string,
      nodeId: r.node_id as string,
      quote: r.quote as string,
      occurrence: r.occurrence as number,
      note: r.note as string,
      color: ((CHAT_COLORS as readonly string[]).includes(r.color as string) ? r.color : "yellow") as ChatColor,
      tags: json<string[]>(r.tags) ?? [],
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      ...(r.chat_title ? { chatTitle: r.chat_title as string } : {}),
    };
  }

  private indexAnnotation(a: Annotation): void {
    this.db.prepare("DELETE FROM annotations_fts WHERE annotation_id = ?").run(a.id);
    this.db.prepare("INSERT INTO annotations_fts (quote, note, tags, annotation_id) VALUES (?, ?, ?, ?)").run(a.quote, a.note, a.tags.join(" "), a.id);
  }

  addAnnotation(a: Pick<Annotation, "conversationId" | "nodeId" | "quote" | "occurrence" | "note" | "color" | "tags">): Annotation {
    const id = newId();
    const at = now();
    this.db
      .prepare("INSERT INTO annotations (id, conversation_id, node_id, quote, occurrence, note, color, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, a.conversationId, a.nodeId, a.quote, a.occurrence, a.note, a.color, JSON.stringify(a.tags), at, at);
    const out = this.annotation(id)!;
    this.indexAnnotation(out);
    return out;
  }

  annotation(id: string): Annotation | undefined {
    const r = this.db.prepare("SELECT a.*, c.title AS chat_title FROM annotations a JOIN conversations c ON c.id = a.conversation_id WHERE a.id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.toAnnotation(r) : undefined;
  }

  updateAnnotation(id: string, patch: Partial<Pick<Annotation, "note" | "color" | "tags">>): Annotation | undefined {
    const cur = this.annotation(id);
    if (!cur) return undefined;
    const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as Annotation;
    this.db.prepare("UPDATE annotations SET note = ?, color = ?, tags = ?, updated_at = ? WHERE id = ?").run(next.note, next.color, JSON.stringify(next.tags), now(), id);
    const out = this.annotation(id)!;
    this.indexAnnotation(out);
    return out;
  }

  deleteAnnotation(id: string): boolean {
    this.db.prepare("DELETE FROM annotations_fts WHERE annotation_id = ?").run(id);
    return Number(this.db.prepare("DELETE FROM annotations WHERE id = ?").run(id).changes) > 0;
  }

  /** Highlights of one chat, or all (newest first), or those with a tag. Only chats that aren't deleted. */
  annotations(opts: { conversationId?: string; tag?: string } = {}): Annotation[] {
    const rows = (
      opts.conversationId
        ? this.db.prepare("SELECT a.*, c.title AS chat_title FROM annotations a JOIN conversations c ON c.id = a.conversation_id WHERE a.conversation_id = ? ORDER BY a.created_at").all(opts.conversationId)
        : this.db.prepare("SELECT a.*, c.title AS chat_title FROM annotations a JOIN conversations c ON c.id = a.conversation_id WHERE c.deleted_at IS NULL ORDER BY a.created_at DESC").all()
    ) as Array<Record<string, unknown>>;
    const list = rows.map((r) => this.toAnnotation(r));
    return opts.tag ? list.filter((a) => a.tags.includes(opts.tag!)) : list;
  }

  /** Every tag, on highlights and on chats, with how often it's used. */
  tags(): Array<{ tag: string; highlights: number; chats: number }> {
    const counts = new Map<string, { highlights: number; chats: number }>();
    const bump = (t: string, k: "highlights" | "chats") => {
      const c = counts.get(t) ?? { highlights: 0, chats: 0 };
      c[k]++;
      counts.set(t, c);
    };
    for (const a of this.annotations()) for (const t of a.tags) bump(t, "highlights");
    for (const c of this.listConversations()) for (const t of c.tags ?? []) bump(t, "chats");
    return [...counts.entries()].map(([tag, c]) => ({ tag, ...c })).sort((a, b) => b.highlights + b.chats - (a.highlights + a.chats) || a.tag.localeCompare(b.tag));
  }

  /** Keep a message word for word through compaction, or stop. */
  setKept(id: string, kept: boolean): MessageNode | undefined {
    this.db.prepare("UPDATE nodes SET kept = ? WHERE id = ?").run(kept ? 1 : null, id);
    return this.getNode(id);
  }

  /** Star or unstar an answer. */
  setStarred(id: string, starred: boolean): MessageNode | undefined {
    this.db.prepare("UPDATE nodes SET starred_at = ? WHERE id = ?").run(starred ? now() : null, id);
    return this.getNode(id);
  }

  /**
   * Starred answers, newest star first, each with a live chat that shows it: its own, or (when that
   * was deleted while branches still use it) a branch that sees it; null when no chat shows it.
   */
  starredNodes(): Array<{ node: MessageNode; conversation: Conversation | null }> {
    const nodes = (this.db.prepare("SELECT * FROM nodes WHERE starred_at IS NOT NULL ORDER BY starred_at DESC").all() as Row[]).map(toNode);
    let branches: Conversation[] | null = null;
    return nodes.map((node) => {
      const own = this.getConversation(node.conversationId);
      if (own) return { node, conversation: own };
      branches ??= this.listConversations().filter((c) => c.branchedFrom);
      return { node, conversation: branches.find((c) => this.isVisible(c, node.id)) ?? null };
    });
  }

  /** Complete how an answer was made once the turn knows it (e.g. the tools it offered). */
  setNodeParams(id: string, params: MessageNode["params"]): void {
    this.db.prepare("UPDATE nodes SET params = ? WHERE id = ?").run(params ? JSON.stringify(params) : null, id);
  }

  /** Replace a node's content parts (e.g. to attach a citation check); everything else stays. */
  setNodeContent(id: string, content: ContentPart[]): MessageNode | undefined {
    this.db.prepare("UPDATE nodes SET content = ? WHERE id = ?").run(JSON.stringify(content), id);
    this.indexNode(id);
    return this.getNode(id);
  }

  finishNode(id: string, patch: Pick<MessageNode, "content" | "usage" | "stopReason" | "error" | "providerState">): MessageNode {
    this.db
      .prepare("UPDATE nodes SET content = ?, usage = ?, stop_reason = ?, error = ?, provider_state = ? WHERE id = ?")
      .run(
        JSON.stringify(patch.content),
        patch.usage ? JSON.stringify(patch.usage) : null,
        patch.stopReason ?? null,
        patch.error ?? null,
        patch.providerState ? JSON.stringify(patch.providerState) : null,
        id,
      );
    this.indexNode(id);
    return this.getNode(id)!;
  }

  /** The meter's estimate of the context an answer was sent with (compared later with reported usage). */
  setContextEstimate(id: string, heuristic: number, predicted: number): void {
    this.db.prepare("UPDATE nodes SET context_estimate = ?, context_predicted = ? WHERE id = ?").run(heuristic, predicted, id);
  }

  /** Summary nodes of a conversation (compactions), newest first. */
  summaryNodes(conversationId: string): MessageNode[] {
    return (
      this.db
        .prepare("SELECT * FROM nodes WHERE conversation_id = ? AND role = 'summary' ORDER BY created_at DESC, rowid DESC")
        .all(conversationId) as Row[]
    ).map(toNode);
  }

  // ----- token calibration (heuristic → provider-reported) -----

  calibration(modelRef: string): { ratio: number; offset: number; samples: number } | undefined {
    return this.db.prepare("SELECT ratio, offset, samples FROM token_calibration WHERE model_ref = ?").get(modelRef) as
      | { ratio: number; offset: number; samples: number }
      | undefined;
  }

  /**
   * Learn how a model's real token counts relate to the heuristic: reported ≈ offset + ratio × heuristic.
   * The ratio comes from consecutive sends on one path (the growth between them, so fixed overhead
   * cancels out); the offset is what's left over.
   */
  recordCalibration(modelRef: string, sample: { heuristic: number; reported: number; prev?: { heuristic: number; reported: number } | null }): void {
    const { heuristic: h, reported: rep, prev } = sample;
    if (!(h > 0) || !(rep > 0)) return;
    const cur = this.calibration(modelRef);
    let ratio = cur?.ratio ?? 1;
    if (prev && h - prev.heuristic > 50) {
      const r = (rep - prev.reported) / (h - prev.heuristic);
      if (r > 0.3 && r < 3) ratio = cur ? ratio * 0.6 + r * 0.4 : r;
    } else if (!cur && h > 1000) {
      const r = rep / h;
      if (r > 0.3 && r < 3) ratio = r;
    }
    // the fixed overhead is only measurable on small contexts; on large ones ratio error swamps it
    let offset = cur?.offset ?? 0;
    if (h < 3000) {
      const off = rep - h * ratio;
      if (Math.abs(off) > Math.max(2000, rep)) return; // e.g. a resumed session holding history we didn't send
      offset = cur ? offset * 0.6 + off * 0.4 : off;
    }
    this.db
      .prepare(
        `INSERT INTO token_calibration (model_ref, ratio, offset, samples, updated_at) VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(model_ref) DO UPDATE SET ratio = excluded.ratio, offset = excluded.offset, samples = samples + 1, updated_at = excluded.updated_at`,
      )
      .run(modelRef, ratio, offset, now());
  }

  // ----- file versions (editor history, DESIGN.md §7.1) -----

  addFileVersion(path: string, hash: string, text: string, keep = 50): void {
    const last = this.db.prepare("SELECT hash FROM file_versions WHERE path = ? ORDER BY id DESC LIMIT 1").get(path) as { hash: string } | undefined;
    if (last?.hash === hash) return;
    this.db.prepare("INSERT INTO file_versions (path, ts, hash, text) VALUES (?, ?, ?, ?)").run(path, now(), hash, text);
    this.db
      .prepare("DELETE FROM file_versions WHERE path = ? AND id NOT IN (SELECT id FROM file_versions WHERE path = ? ORDER BY id DESC LIMIT ?)")
      .run(path, path, keep);
  }

  fileVersions(path: string): Array<{ id: number; ts: string; hash: string; size: number }> {
    return this.db
      .prepare("SELECT id, ts, hash, length(text) AS size FROM file_versions WHERE path = ? ORDER BY id DESC")
      .all(path) as Array<{ id: number; ts: string; hash: string; size: number }>;
  }

  fileVersion(path: string, id: number): string | undefined {
    const r = this.db.prepare("SELECT text FROM file_versions WHERE path = ? AND id = ?").get(path, id) as { text: string } | undefined;
    return r?.text;
  }

  /** A Codex thread has a later turn than `turns` (another answer continued it). */
  threadAdvanced(threadId: string, turns: number): boolean {
    return !!this.db
      .prepare("SELECT 1 FROM nodes WHERE json_extract(provider_state, '$.threadId') = ? AND json_extract(provider_state, '$.turns') > ? LIMIT 1")
      .get(threadId, turns);
  }

  // ----- skills -----

  skillUsed(name: string): void {
    this.db
      .prepare("INSERT INTO skill_usage (name, uses, last_used) VALUES (?, 1, ?) ON CONFLICT(name) DO UPDATE SET uses = uses + 1, last_used = excluded.last_used")
      .run(name, now());
  }

  skillUsage(): Map<string, { uses: number; lastUsed: string }> {
    const rows = this.db.prepare("SELECT name, uses, last_used FROM skill_usage").all() as Array<{ name: string; uses: number; last_used: string }>;
    return new Map(rows.map((r) => [r.name, { uses: r.uses, lastUsed: r.last_used }]));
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
        e.costUsd ?? (e.billing === "api" ? (this.pricer?.(e) ?? null) : null),
        e.estimated ? 1 : 0,
      );
    if (e.segments) this.db.prepare("UPDATE usage_events SET segments = ? WHERE rowid = last_insert_rowid()").run(JSON.stringify(e.segments));
  }

  /** Price API calls recorded before a price was known (rows that already have a cost keep it). */
  backfillCosts(): number {
    if (!this.pricer) return 0;
    const rows = this.db.prepare("SELECT * FROM usage_events WHERE cost_usd IS NULL AND billing = 'api'").all() as Row[];
    let n = 0;
    for (const r of rows) {
      const cost = this.pricer({
        provider: r.provider as string,
        modelRef: r.model_ref as string,
        kind: r.kind as UsageEvent["kind"],
        billing: "api",
        inputTokens: r.input_tokens as number,
        outputTokens: r.output_tokens as number,
        cacheReadTokens: r.cache_read_tokens as number | null,
        cacheWriteTokens: r.cache_write_tokens as number | null,
        estimated: !!r.estimated,
      });
      if (cost === null) continue;
      this.db.prepare("UPDATE usage_events SET cost_usd = ? WHERE id = ?").run(cost, r.id as string);
      n++;
    }
    return n;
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
