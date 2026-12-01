# 5. RAG over a shared library folder

Part of the [design](../DESIGN.md).

**Why:** Your own papers and notes should be searchable in chats without uploading them each time.


- **Library roots** configured in `config.yaml` (e.g. `~/Library/CloudStorage/…/Library`,
  `~/Documents/papers`). Each root has include/exclude globs.
- **Indexer** (job queue): Node's `fs.watch` (recursive) → hash check → extract (§4, reusing the
  upload pipeline; markdown is cached by content hash) → chunk (heading-aware, ~800 tokens, 15%
  overlap; tables kept whole; chunks never span pages unless a page is nearly empty, so citations name
  one page) → embed (Ollama embed model) → store with metadata (path, title, page, heading path,
  mtime). The code is in `packages/retrieval/src/library.ts`.
- **Index**: it lives in `myllama.db` (`library_files`, `library_chunks`, FTS5 `library_fts`,
  sqlite-vec `library_vec` created with the model's dimensions; `library_meta` records the model).
  Changing the embedding model triggers a full reindex.
- **Retrieval**: hybrid. Queries get the embedding model's instruction prefix (qwen3-embedding, nomic,
  embeddinggemma, mxbai). BM25 (FTS5) and cosine KNN, 40 hits each, are fused with reciprocal rank
  fusion (k = 60). Top-k with a token budget.
- **Two modes**, chosen per model, not by setting: `library_search(query, scope?)` for models that
  call tools, injected passages (a "Library context" block) for others.
- Citations link to an in-app viewer (`/library/f/<id>?page=N`) that scrolls to the extracted text at
  that page; Finder reveal is a button there.
- Library page in the UI: roots, index status (files, chunks, errors), reindex, test-query box that
  shows retrieved chunks and scores.

**Composer.** The Web, Library and Calculator switches share one Tools menu. Web search has one
switch and a "how" choice (provider's own search / model calls web tools / search first), limited to
what the selected model supports. The Library switch is the chat's setting (`conversations.library`,
migration v17; NULL takes `project.yaml` `library`, off outside projects), decided on the server
(`chatLibrary`, never with nothing indexed); the other switches stay per browser.

**Answer details.** Each assistant node stores how it was made (`nodes.params`, migration v17,
`ReplyParams`): provider kind, effort, temperature, context window, max output, web search mode,
library, research, the tools offered, agent folder and approvals, and what was masked. Clicking an
answer's stats line shows them with its usage.

*Not built:* a reranker (local cross-encoder or LLM rerank), chokidar as the watcher.
