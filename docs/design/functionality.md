# 5. Additional functionality

Part of the [design](../DESIGN.md).

## 5.1 File upload and extraction pipeline

```mermaid
flowchart LR
  U[Upload / paste / drop] --> S[Store blob\n~/.myllama/data/files/sha256]
  S --> D{Detect type}
  D -->|image| I[Resize ≤ provider limit] --> V{model has vision?}
  V -->|yes| Native[Send as image part]
  V -->|no| OCR[OCR / caption via local vision model]
  D -->|pdf docx pptx xlsx html md csv code| X[py-worker extract]
  X --> T[Markdown + tables + page map]
  T --> Z{fits budget?\n< inline limit}
  Z -->|yes| Inline[Inline into context\nas a file block]
  Z -->|no| Cut[Cut at a page boundary;\nread_attachment reads the rest]
```

- Content-addressed storage (sha256), so the same file is extracted once. Uploads are keyed by
  sha256 in an `uploads` table; extraction runs in the background and the send waits for it.
- The worker is FastAPI over a Unix socket (`services/py-worker`, `uv run`), with pdfplumber (PDF
  text, tables and headings by type size, page markers; pypdfium2 renders scanned pages), markitdown (Office/HTML) and ocrmac (Apple Vision) for pages without a
  text layer; rows are grouped by position so tables stay readable. docling is not used (heavy).
  PyMuPDF (pymupdf4llm, AGPL-3.0) is an optional extension (`extensions/optional/pymupdf`): it has the
  worker install it with `uv run --with` and load its module (`MYLLAMA_PDF_MODULE`) instead of
  pdfplumber; faster on large files and better at headings (docs/research/pdf-extraction.md). The fallback is pdfjs-dist / mammoth / HTML-to-text.
- Extraction output: markdown with page markers, extracted tables, metadata (title, pages, author),
  and an extraction-quality flag (text layer vs OCR).
- Images are scaled down with macOS `sips` above 4.5 MB. Native PDF input to providers isn't used:
  every PDF is extracted, so all models get the same text.
- Inline limit is configurable (default: 25% of the model's context). Above it, a file is cut at a
  page boundary and the `read_attachment` tool reads the rest.
- The file chip shows type, pages, tokens and "inline" vs "indexed"; click opens the extracted text.

*Not built:* audio transcription (whisper.cpp), a conversation-scoped index for large attachments
(with `file_search`), OCR or captioning of images through a local vision model for models without vision.

## 5.2 Web search

- Native search when the model has it (Anthropic `web_search_20260209`, OpenAI `web_search`) and the
  user hasn't forced the local backend.
- Otherwise a myllama `web_search` + `web_fetch` tool pair with pluggable backends: SearXNG (local,
  default for offline-friendly setups), Brave Search, Tavily, DuckDuckGo and Wikipedia.
- `web_fetch` is the server's own HTML-to-text (`packages/research/src/pages.ts`), locked down to
  public http(s) addresses with size, time and redirect limits.
- Results are rendered as numbered citations.

*Not built:* Exa and Ollama web search as backends, `trafilatura`/Readability extraction, a result
cache (URL → content, 24h).

## 5.3 Deep research

A background job, not one long completion.

1. **Clarify** (M14): for a new run the model first says whether the question is specific enough. If
   not, it returns 2–4 questions (scope, time range, region, depth, what the report is for), each with
   the answer it would go with, and the run pauses in `awaiting_answers`. The card shows the questions
   with those answers filled in; **Start research** sends them (cleared ones stay open), **Skip the
   questions** goes on without. The answers are stored in the job's input and go into the plan and the
   report prompts. `research.clarify: off` in config.yaml leaves the step out; an unreadable reply
   doesn't hold the run up.
2. **Plan**: the lead model writes a research plan (sub-questions, source types). With
   `research.reviewPlan` the run pauses in `awaiting_plan` so the plan can be edited.
3. **Gather**: for each sub-question, a worker runs a search → fetch → extract-notes loop with a
   per-worker budget (queries, pages, tokens). Workers run in parallel (configurable concurrency).
   With the chat's Library switch on, each worker also searches the library (`ResearchDeps.library`,
   the best four passages, with the knowledge graph's other names); the passages come first among
   its sources, with their text, and the report cites them like web pages. In native mode they go
   to the model next to its own search. Without any web search, a run with the library on reads only
   the library (`web: false`). A masked model's queries get their real names back before the
   library is searched, since it's on this machine.
4. **Synthesize**: the lead model writes a report with inline citations from the notes, not the raw
   pages.

**The graph as the basis** (M17). With the Library on, a run starts from a part of a knowledge graph,
chosen once when the job starts and stored in its input (`graphBasis`), so a resumed run keeps it. The
research extension asks the knowledge-graph extension through the `knowledgeGraph` contract
(`basis(question, {projectId, choice})`); without that extension a run is as before. The choice is
the run's (`researchGraph` in the send body: `"none"` or a selection, picked next to the Research
switch), else the project's default (`research:` in `projects/<id>/knowledge-graph.yaml`: graph,
snapshot, types, predicates, files as globs, hops 0–2, limit), else the graph chats use.
`selectBasis` starts from the entities the question names (`namedIn`) that fit the types (with the
narrower ones from the schema's hierarchy) and are mentioned in the selected files; when it names none
and the selection narrows the graph, the most mentioned entities that fit. It then adds neighbours
by the selected predicates, `hops` steps out, up to `limit`, and writes one line per entity (type,
other names, description, relations to other chosen entities, places) within 2,500 tokens, citing
places as `[[gN]]`. The planner gets the entity lines without the numbers and is asked to anchor
sub-questions on them and look for what the graph doesn't say; each worker gets the lines whose
entity (or another name of it) its sub-question names, as background to check, not to cite; the
report's notes start with a "From the knowledge graph" section whose places are the first sources.
The state records `graph: {from, entities, relations}` for the card.

Jobs: the research extension (`extensions/research/server/researchJobs.ts`) runs each run as a job keyed by its answer node, apart from
the request that started it. The SSE stream (and `POST /api/ext/research/:id/watch`) only follows it, and
`/stop` stops it. `research_jobs` (migration v12) stores the input and the runner's last checkpoint
(plan, per-step notes and sources, time, cost, tokens), written after the plan and every finished
sub-question. `/resume` continues from it, optionally with an edited plan (unchanged sub-questions keep
their notes), and jobs left running are resumed at startup, so a follow-up turn can cite the notes
without refetching.

Budgets: max sources, max cost and max minutes are set per run and default from config. The cost
budget counts priced API calls (`store.pricer`); at a limit the gathering is aborted, the rest is
marked skipped and the report is still written. A used-up Stats budget (total, this provider or this
project) blocks the start and the report.

Output: the UI shows a research card in the chat with live progress (plan, sub-questions, sources
found, tokens/cost spent, Stop). The report streams into a canvas document through `CanvasWriter`
(`packages/documents/src/canvasWriter.ts`; a resumed run rewrites the same document), with a Sources
list appended; the chat text is its first paragraph. Research gets only AGENTS.md, project and chat
prompts as its system prompt (no canvas or skills instructions), and stray `<document>` tags are
filtered.

Each run's notes and sources are also saved as `~/.myllama/data/research/<answer-id>.md`.

**The research workspace** (M17). A project's Research tab (`projectViews`, at `/p/<id>/research`)
holds a tree of questions in the research extension's `research_questions` table (project, parent,
position, question, notes, model, limits, suggested, and the conversation and answer node of its
latest run). A run is an ordinary research chat in the project: the tab posts the question (with its
parent questions and notes) to `/api/messages` with `research: true` and `researchBudget` (the
question's limits over config.yaml's), records the answer node from the stream
(`POST /questions/:id/run`) and lets go once the job has sent its first state, since the job runs on
its own. So clarifying questions, plan review, steering, resume and the project's graph basis need
nothing new; the tree reads each run's state, short answer and report from its node. A waiting run's
questions can be skipped from the tab (`/:nodeId/resume {skip}`). **Suggest**
(`@myllama/research/workspace`: `suggestPrompt`, `parseSuggestions`) asks the model for
sub-questions of an open question or follow-ups of an answered one, with its path, notes, short
answer and the graph entities it names (`knowledgeGraph.named`), and adds them with `suggested = 1`
until accepted. **Write report** reads each answered question's report document (`reportBody`, and
its `## Sources` list for the numbers), merges them under their questions with one source list
(`combineFindings`, which renumbers each report's citations), and has the model write one report
(`synthesisPrompt`, with the project's system prompt and the questions still open) into a project
document, a new version each time (`research_reports` keeps which). Model calls outside a chat are
masked like the project's chats (`privacy.forRequest`).

*Not built:* findings as claims linked to entities (a question shows the entities it and its answer
name), a separate (cheaper or local) worker model, the automatic review pass.

## 5.4 RAG over a shared library folder

- **Library roots** configured in `config.yaml` (e.g. `~/Library/CloudStorage/…/Library`,
  `~/Documents/papers`). Each root has include/exclude globs.
- **Indexer** (job queue): Node's `fs.watch` (recursive) → hash check → extract (§5.1, reusing the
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

## 5.4a Knowledge graph from the library (M15)

The `knowledge-graph` extension (`extensions/knowledge-graph`) builds a graph of entities and
relations from library files and ties each to where it was found.

- **Store:** its own tables (M34): `kg_entities` (label, a normalized key, type, description),
  `kg_aliases`, `kg_relations` (source, predicate, target, confidence; one row per triple),
  `kg_mentions` (entity or relation → library file, character range in the file's extracted text,
  page, quote), `kg_files` (how far extraction got in each file, by content hash), `kg_schemas`
  (classes and predicates), `kg_merges` (suggested merges and what was decided) and `kg_fts` (FTS5
  over labels, aliases and descriptions, a label counting most).
- **Extraction** (`server/extract.ts`, `server/job.ts`): a file's cached text (Markdown with page
  markers, §5.4) in pieces of about 6,000 characters cut at paragraph breaks; one call per piece to a
  model (temperature 0, effort off) that returns JSON entities (name, type, description, aliases) and
  relations (source, predicate, target, a verbatim quote). **Grounding:** an entity is kept only where
  its name or an alias occurs in the piece as a whole word, and each occurrence becomes a mention with
  its page; a relation needs both ends found, and counts as sure (1) when its quote is in the text,
  half (0.5) when it isn't. With a schema, other types and predicates are dropped; without one, a
  starter set (GAPS.md G10) that the model may extend.
- **Runs:** one at a time in the background, with progress (`graph_changed` events), Stop, a time
  budget (120 minutes by default) and, for online models, the budgets of §11 and masking (§5.5a). A
  file's progress is kept per piece, so a stopped run continues; a changed file is extracted again.
  The default model is a local one of 7–15B, as for name detection. Usage is recorded as
  `extraction`.
- **Updates:** `GET /updates` compares the graph's files with the library (`pendingUpdates`): changed
  (another text hash or piece count), unfinished, removed from the library, new in the library.
  `POST /update` takes removed files out and reads changed and unfinished ones, and the new ones when
  asked. With `all`, every file is read again from the start (after a new schema or model); a file's
  old mentions go only when its turn comes, so a stopped run leaves the others as they were.
- **Entity resolution:** names with the same key (case, accents, punctuation, a leading article and a
  plural s ignored) are one entity, and the names the text gives are its aliases. After a run, pairs
  that may be one thing (an abbreviation and its long form; names of one type at least 85% alike)
  wait as suggestions on the page; merging moves names, mentions and relations.
- **Outputs** (`server/outputs.ts`): a **glossary** (Markdown: terms with type, other names,
  description and up to three library links with page), a **taxonomy** (a nested list from `is_a`
  and `part_of`, SKOS broader, one parent each, grouped by the root's type), a **graph** canvas
  document (type `graph`: JSON nodes and edges, the 150 most mentioned entities, one type, or one
  entity's neighbourhood) shown with Cytoscape.js, and exports: Turtle and JSON-LD (SKOS labels and
  definitions, `skos:broader`, other predicates under `urn:myllama:kg:p:`), CSV and GraphML.
- **In chats:** `graph_search` (entities by name or description, optionally of one type) and
  `graph_neighbors` (an entity's relations with their quotes), offered when the chat's Library switch
  is on and the graph isn't empty. Their mentions become the answer's numbered sources, like
  `library_search`, one per file and page. With the Library on, the `context` hook adds a
  **Knowledge graph** part for every model (the entities the message names, by name or alias, longest
  name first; description, relations and where found; ≤ 800 tokens, placed with the sources; its
  places are numbered sources after the ones searched first, cited like library passages), and
  `expand_query` gives library searches the other names of what they ask about (keyword phrases, and
  next to the query for the meaning search). ROAD.md M42.
- **Links to the text:** every source link carries the start of its quote (`libraryUrl(file, page,
  quote)` → `/library/f/12?page=3&q=…`, ≤ 100 characters without Markdown signs). The library's file
  viewer finds it in the rendered text, comparing without spaces, Markdown signs or case and preferring
  the occurrence after the page's heading, then highlights it (CSS Custom Highlight API) and scrolls
  to it. Library passages link the same way.

- **Named graphs and snapshots** (M16, `server/graphs.ts`): the registry (`kg_graphs`,
  `kg_snapshots`, `kg_ontologies`) is in myllama's database, and so is the library's graph from M15;
  every other graph is a database file of the same tables in `<data>/knowledge-graphs/<id>.db`. A
  snapshot copies a graph's tables into `<id>@<timestamp>.db` (ATTACH, INSERT … SELECT), opened
  read-only, with the ontology version and model at the time. Every route takes `?graph=&snapshot=`;
  writes to a snapshot are refused. One graph is marked for chats (the `context` and `expand_query`
  hooks and the graph tools use it). Documents and exports name their graph, snapshot and ontology.
- **Ontologies** (M16, `server/ontology.ts`): RDF is parsed by the `rdf` contract, which the `rdf`
  extension provides (n3, rdfxml-streaming-parser, jsonld with a document loader that refuses remote
  contexts), so neither the core nor this extension depends on the parsers; CSV term lists are read
  here. OWL and RDFS classes become schema classes, object properties schema predicates (each with
  its broader one from `rdfs:subClassOf`/`subPropertyOf` as `kg_schemas.parent`, the first by name
  when there are several; a CSV's `broader` column for classes), SKOS
  concepts and instances of the classes entities marked `imported` (kept by `prune` without
  mentions), `skos:broader`/`narrower`/`related` and the ontology's own properties their relations
  (`broader` counts as a taxonomy link). Labels prefer the user's language. Each import of a name is a
  new version; applying one replaces what the previous one imported (in one savepoint). During
  extraction, the imported terms a piece names (`namedIn`) are listed in the prompt with their names
  and types, and grounding joins the model's names to them through their aliases. The hierarchy
  steers: the prompt lists types as "x (a kind of y)" and asks for the most specific; `resolve` and
  `merge` let a type give way to a narrower one under it; type filters (page, graph documents,
  `graph_search`) include the narrower types, and the page lists them as a tree (`typeTree`); the taxonomy document has a type tree and the RDF exports the schema
  with `rdfs:subClassOf`/`subPropertyOf`. Cycles stop the walk; a parent not in the schema is dropped.
- **Obsidian vaults** (M16, `server/vault.ts`): a library root with an `.obsidian` folder. Reading a
  vault resolves each note to an entity (type, aliases and description from its front matter; a
  generic type "note" gives way to the note's own), and its `[[links]]` (`links_to`), tags (`tagged`
  to `#tag` entities), `key:: [[X]]` fields and front-matter properties holding links (named after
  the key) to relations, with mentions at the link. Its files are recorded with a `vault:` hash, so an
  update reads a changed note again without a model. Write-back proposes a note per entity into a
  folder inside the vault (no hidden folders, no `..`), as before/after for a diff; writing re-checks
  that each file is in that folder, is myllama's (`myllama: knowledge-graph` in its front matter) or
  new, and is unchanged since the proposal.

*Not built:* extraction from attachments, canvas documents or chats (library files only); M13's
detector finding spans first (the model names them, and grounding checks them); embedding
similarity in entity resolution (with M31's vectors); a project's own graph (one graph is used in
chats); ontology datatype properties and reasoning beyond the hierarchy (domain and range, equivalent
classes, restrictions); the model-kept wiki (ROAD.md M44).

## 5.5 Tool runtime and MCP

- Built-in tools: `web_search`, `web_fetch`, `read_attachment`, `calculator` (a parser, not eval),
  `library_search`, `load_skill` and `read_skill_file`, plus document tools over library, project and
  attachments (`list_documents`, `outline`, `read_section`, `read_pages`). The tool code is in
  `packages/tools/src`. Canvas documents use the tag convention (§7.2), not tools. Project documents
  are pinned or @-mentioned (§7.3).
- The tool loop runs server-side (client tools) with a max-iterations cap and a per-tool approval
  policy: `auto`, `ask` (UI prompt), `deny`; policies live in `config.yaml` `tools:`. After 8 rounds
  the model gets one more turn with `tool_choice: none` and must answer.
- Adapters emit `tool_call` events and the provider's raw assistant turn (Anthropic thinking blocks,
  OpenAI reasoning items with `reasoning.encrypted_content`), which the loop sends back unchanged with
  the results. Later turns see a one-line note per call, not its result.
- `web_search` results are numbered into the answer's sources, so citation chips work.
- MCP client: `apps/backend/src/mcp.ts` uses `@modelcontextprotocol/sdk` (stdio and streamable HTTP).
  It reads `~/.myllama/mcp.yaml` (Claude Desktop's `mcpServers` shape plus `enabled`, `policy`,
  `timeout`, so configs can be copied over), starts enabled servers at boot, diffs on every change of
  the file, and re-lists tools on `tools/list_changed`. Tools are offered as `mcp__<server>__<tool>`
  (sanitized, at most 64 characters) when the composer selects `mcp:<server>`; their policy defaults
  to the server's `policy` (`ask`). Results are flattened to text (resources inline, images noted).
  Settings → MCP adds servers from a pasted Claude Desktop config.
  `apps/backend/test-fixtures/mcp-test-server.mjs` is a small stdio server used by the tests.

*Not built:* `run_python`, `file_search`, `project_search`, a `deep_research` tool (research starts
from the composer instead), `create_document` / `update_document` / `save_to_project` as tools.

## 5.5a Pseudonymization

Names in `~/.myllama/pseudonyms.yaml` (name, aliases, kind, a stable placeholder such as `PERSON_1`)
are replaced before text goes to a non-local provider, in chats where `pseudonymize` is on
(`conversations.pseudonymize`, migration v14; NULL takes `project.yaml` `pseudonymize`). Identifiers
found by pattern have their own switch, `mask` (`conversations.mask`, migration v16, which copied
`pseudonymize` to keep existing chats as they were; `project.yaml` `mask`); `privacyParts` combines
the two and `Pseudonyms.nameMap(parts)` builds the map for names, patterns or both. The code is in
`packages/privacy/src` (`pseudonyms.ts`, `masking.ts`, `nameFinder.ts`).

`pseudonyms.ts` compiles one case-insensitive, whole-word regex (longest form first) and a restorer
that maps `[PLACEHOLDER]` (brackets optional) back, holding back a streamed tail that may still become
one. `pseudonymizedChat` wraps a provider: request messages (and tool-call arguments in history)
are pseudonymized, text, thinking and search queries restored. It wraps the chat loop, deep research,
compaction and the claim check; `ctx.privacy(conv, providerId)` decides (a switch on, billing not
local, something to replace). Research jobs store the parts in their input, so a resumed job masks
the same way. Tool calls arrive with placeholders: local tools (`read_attachment`, `calculator`,
`library_search`, `load_skill`, `read_skill_file`) run with the names restored, web and MCP tools with
the placeholders (web search queries drop them), and results go back pseudonymized while the answer's
rows show real names. Names are suggested by a local model only (`POST /api/pseudonyms/suggest`, in
8k-character chunks, JSON reply, kept only when the name occurs in the text).

Listed names also match with a genitive s ("Annas" → `[PERSON_1]s`; capitalized names of three letters
or more). Titles are taken off people ("Herr Okonkwo" → "Okonkwo", "Dr. Ines Kraft" → "Ines Kraft")
and "Firma" off organizations, so the title stays readable in front of the placeholder.

**Pattern masking** (`masking.ts`) runs before names: emails, phone numbers (7–15 digits, not dates,
not the tail of an account number), IBANs (mod-97), card numbers (Luhn), optionally IPv4, and custom
regexes (`pseudonyms.yaml` `patterns:`). A value's key is normalized (phone digits with +, IBAN without
spaces, lower-case email) and its placeholder stored in `masked_values` (migration v15), so it stays
the same across chats; restoring looks any `PREFIX_n` up there. When placeholders were used, a system
note tells the model to use them as written.

**Name detection.** With a `NameFinder` set, a names map can `prepare(messages)`: `pseudonymizedChat`
awaits it before every call, so the chat loop, deep research, compaction and the claim check all get
it. The finder cuts each message into ~4k-character pieces, skips pieces it has seen (SHA-1, in
memory), and runs the engine: GLiNER in the py-worker (`POST /ner`, labels person, organization and
optionally location, threshold 0.5; the `ner` extra is only installed when `privacy.detectNames:
worker`, and the worker restarts when that changes) or a local model with the suggest prompt,
hardened against instructions in the text (the text is framed as data, the reply format comes after
it). `auto` uses GLiNER when the worker has it, else the smallest local chat model of 7–15B parameters
(llama3.2:3b took capitalized German nouns for names and was confused by instructions in the text;
llama3.1:8b got all four test texts right in 0.5–2 s).

Results are cleaned (real occurrences only, capitalized, no placeholders, no leading lower-case word
except particles such as "von"); aliases a model returns are dropped, and parts of known names
("Vogt" of "Petra Vogt", "Bau" of an ignored "Kesselring Bau") and genitive forms of them are skipped.
New names go to `found_names` (migration v20: name, kind, placeholder, status `auto | ignored`, the
chat, reviewed, engine) with the next placeholder free across the list and found names, and the
list's own new entries skip found placeholders too. Maps include found names with status `auto`;
restoring also looks placeholders up live, so a map made before a name was found still restores it. A
failure leaves the request masked by the list only and shows in Settings → Privacy. Events:
`names_found`. API: `GET /api/pseudonyms/found`, `PATCH` (status), `POST …/found/review`, `POST
…/found/list` (to the list, same placeholder), `DELETE`, `GET /api/pseudonyms/detection`. UI: a notice
above the composer for unreviewed names in the chat; a "Names found in chats" table in Settings →
Privacy with the engine choice and "also places".

GLiNER (`urchade/gliner_multi-v2.1`, ~50 ms per text on this Mac after a one-time model download)
keeps people from 0.3, places from 0.5 and organizations from 0.7: "Ada" in a sentence that also gave
instructions scored 0.35, "Schule" scored 0.63 as an organization, and nothing else on the test texts
(German, English, French, with and without names) scored below 0.5. On eleven test texts GLiNER and
llama3.1:8b found the same names; both missed a one-word company ("Ostwerk"); neither flagged anything
in texts without names.

**UI.** In the chat header the **Mask** menu holds both switches, **Names** and **Identifiers**, each
falling back to the project's default (the project's settings page sets `pseudonymize` and `mask` for
new chats); the button reads Mask, Names masked, IDs masked or Masked, and is highlighted only when an
online model is chosen and something would be replaced.

*Not covered:* images, and files an agent (Claude Code, Codex, Vibe) reads itself.

## 5.6 Routing and source verification

There is no behavior policy file and no router. The composer's switches decide what an answer may
draw on (web search, library, tools, research), and each answer records them (§5.4 "Answer details").
What exists for source verification:

- **Citation integrity** (deterministic, always on): `[n]` must point to a source given that turn;
  answers whose numbers don't match are shown without broken links.
- **Claim support**, on demand: a **Check citations** action on an answer
  (`packages/research/src/citationCheck.ts`). One model call per cited source judges each citing
  sentence supported / partial / unsupported / unclear with a quote, and a verdict whose quote isn't
  in the source is downgraded.
- Where the provider has native citations (Anthropic `citations` on document blocks, web search result
  citations), those serve as the source mapping.

*Not built:* a `behavior.yaml` policy (global, with per-project override in `project.yaml`); request
routing (`context` / `model` / `web` / `tools` / `auto` routes with prompt contracts, rules,
retrieval check and classifier, a route chip, "Retry with route", stored route decisions); checks for
quoted passages and for URLs, DOIs and arXiv ids in the text; reference existence (HEAD, Crossref,
OpenAlex); self-consistency sampling; the `annotate` / `repair` / `block` actions and verification
badges; usage statistics of kind `verify`. Starting points from the original plan, to be checked
for current state and license before adopting:

| Approach | What it does | Use here |
|---|---|---|
| SelfCheckGPT (`potsawee/selfcheckgpt`) | sample-consistency hallucination detection, no external sources | self-consistency check |
| FActScore (`shmsw25/FActScore`) | split into atomic facts, verify each against a knowledge source | claim splitting |
| SAFE / LongFact (`google-deepmind/long-form-factuality`) | per-fact verification with search | claim support with web |
| RARR (Gao et al., 2022) | research-and-revise: find evidence, then edit unsupported text | `repair` action |
| Chain-of-Verification (Dhuliawala et al., 2023) | model drafts verification questions, answers them independently, revises | `repair` action |
| ALCE (`princeton-nlp/ALCE`) | benchmark + metrics for citation recall/precision | eval set for citation checks |
| MiniCheck (`Liyan06/MiniCheck`), AlignScore, Vectara HHEM (`vectara/hallucination-leaderboard`) | small grounding / entailment models | local claim-support checker |
| RAGAS (`explodinggradients/ragas`), TruLens, DeepEval | faithfulness / groundedness metrics for RAG | offline evaluation of the whole pipeline |
| Self-RAG (`AkariAsai/self-rag`), Corrective RAG, Adaptive-RAG | retrieve-or-not decisions and retrieval quality gates | routing |
