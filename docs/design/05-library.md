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
- **Reranker (M31)**: with `library.rerank` set, the best 30 fused passages go to a cross-encoder in
  the Python worker (`POST /rerank`, the `rerank` extra: PyTorch and sentence-transformers). A passage
  is read in overlapping windows of 220 words, each headed by its title and heading, and scores its
  best window; the model runs in half precision on the GPU. If the worker can't rerank, the fused
  order stands. Measured in [research/rageval.md](../research/rageval.md).
- **Scopes (M31)**: `library_files.scope` is NULL for the library's own files, `project:<id>` for a
  project's indexed documents and `att:<sha>` for a long attachment (both added by `syncScope`). A
  search takes `library` (the library's files), `folders` (absolute paths, subfolders included) and
  `scopes`; `allowed()` turns them into SQL, applied before ranking: BM25 joins the files table, and
  the vector side compares every allowed passage exactly (`vec_distance_cosine`) instead of
  approximate KNN over the whole index. A chat's folders are `conversations.library_folders`
  (migration v25), else its project's `libraryFolders`; `libraryScope` (`chat/models.ts`) builds the
  turn's scope, and `library_search` and the automatic search use it.
- **Two modes**, chosen per model, not by setting: `library_search(query)` (in the chat's scope) for models that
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

*Not built:* an LLM rerank, chokidar as the watcher, a folder argument for `library_search` (the
chat's folders apply instead).
