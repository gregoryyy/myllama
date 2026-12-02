// The database schema as numbered migrations (PRAGMA user_version), oldest first. A migration is
// never changed once released; a change is a new one at the end.

/** A message's text for the search index (its text parts), selected as (text, node_id, conversation_id). */
export const NODE_TEXT_SELECT = `SELECT t, id, conversation_id FROM (SELECT n.id, n.conversation_id, n.role,
  (SELECT group_concat(json_extract(j.value, '$.text'), char(10)) FROM json_each(n.content) j WHERE json_extract(j.value, '$.type') = 'text') AS t
  FROM nodes n) n`;

export const MIGRATIONS: string[] = [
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
  // v24 (M26): requests from other apps through the OpenAI-compatible endpoint are counted per app
  `
  ALTER TABLE usage_events ADD COLUMN client TEXT;
  `,
  // v25 (M31): library files that belong to a project (its indexed documents) or to an attachment, not
  // to a library folder; a chat's library folders (JSON list of paths, NULL: its project's, else all)
  `
  ALTER TABLE library_files ADD COLUMN scope TEXT;
  CREATE INDEX library_files_scope ON library_files (scope);
  ALTER TABLE conversations ADD COLUMN library_folders TEXT;
  `,
];

