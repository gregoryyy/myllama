# Roadmap

The milestones: those built (their story is in [RELEASE.md](RELEASE.md), their design in
[DESIGN.md](DESIGN.md)) and those planned, with scope, size and when each is done. Open design
questions are in [GAPS.md](GAPS.md); the structure the milestones build on is in [ARCH.md](ARCH.md).
A planned milestone keeps its design notes here until it is built; its *As built* notes stay with
it as the record of how the plan was carried out.

---

## 1. Built

All built and verified against their "done when" (see each section's *As built* note).

| # | Scope | Done when |
|---|---|---|
| M1 | Skeleton: monorepo, server, UI shell, SQLite, Ollama chat streaming, model picker, full markdown rendering (DESIGN.md §2.6), usage events recorded from day one | can chat with a local model; code, math, tables and mermaid render while streaming |
| M2 | Conversation tree: copy/edit/retry/branch, sibling navigation, stop | all six message actions work and survive reload |
| M3 | Anthropic + OpenAI adapters, effort mapping, keys in Keychain, Settings UI from schema, YAML sync | switch models mid-chat across three providers |
| M4 | Markdown editor (DESIGN.md §12.1); context assembler, meter, AGENTS.md, projects with modules, manual + auto compaction | prompts editable in-app; meter matches provider-reported usage within 5% |
| M5 | Canvas (DESIGN.md §12.2): create/update tools, versions, diff, selection actions, export; project documents (DESIGN.md §12.3) with context modes | a report is drafted in the canvas, edited by both sides, saved to a project and used in a new chat |
| M6 | Token statistics (DESIGN.md §3.6): message footer, conversation Stats tab, Stats page, budgets, export | totals match provider dashboards for a test day |
| M7 | Ollama model management UI (pull/delete/copy/create/ps/unload) | full lifecycle without the CLI |
| M8 | Files pipeline + py-worker; tool runtime; web search (native + SearXNG/Brave) | PDF with tables answered correctly; cited web answers |
| M9 | Library RAG: indexer, hybrid search, citations, Library page | answers cite file + page from the shared folder |
| M10 | Skills index + load_skill; MCP client | an existing Claude Code skill works unchanged |
| M11 | Claude Code + Codex providers (chat mode, then agent mode) | a chat runs on the subscription and resumes after restart |
| M12 | Deep research jobs (report opens in the canvas) | report with citations, budgets enforced, resumable |

**After M12**

| Change | Where |
|---|---|
| Skills are myllama's own; Claude Code skills are imported, not used directly | DESIGN.md §3.4 |
| Context meter: the provider's own prompt and tools shown apart; calibration from the first call's context, agent mode apart | DESIGN.md §3.2 |
| Agent mode: Claude Code limited to its core tools (35k → 9k tokens per call) | DESIGN.md §1.5 |
| Codex gets myllama's tools through a loopback MCP endpoint | DESIGN.md §1.5 |
| Privacy: pseudonymized names and masked identifiers for online models | DESIGN.md §11 |
| Privacy: separate per-chat switches for names and identifiers (migration v16), project defaults for both | DESIGN.md §11 |
| Mistral: the API (`mistral`) and the Vibe subscription (`vibe`), with myllama's tools over Vibe's agent socket | DESIGN.md §1.4a, DESIGN.md §1.5 |
| Refactor: the chat module split into `chat/`, shared helpers, the chat view split into hooks | ARCH.md §1.3 |
| Projects open on their chats; settings on their own page (`/p/:id/settings`) | DESIGN.md §3.3 |
| Library on or off per chat and per project; each answer records its model and parameters | DESIGN.md §5 |
| Starred answers and a Starred page | DESIGN.md §2.4 |
| Queue and steer messages while an answer runs | DESIGN.md §2.3 |
| Memory (memory.md, a project's memory.md, the remember tool, /remember) | DESIGN.md §3.4a |
| Compare models side by side (parallel retries of one answer, shown in columns) | DESIGN.md §2.4 |
| Search across chats: SQLite FTS5 over message text (`nodes_fts`, migration v19), the Search page | DESIGN.md §2.5 |
| Voice: dictation with whisper.cpp on this machine, answers read aloud with local voices | DESIGN.md §2.7 |

---

## 2. Milestones M13–M19 (planned 2026-11-28)

Ideas collected on 2026-11-28, ordered by value for one daily user and by what each needs from the
ones before it. M13 and M18 are built. One piece runs through them: **finding entities in text**
(M13) serves masking, the semantic layer (M15–M16) and research (M17), so it comes first.

Sizes here and in the tables below are a developer's working days (8 h). With Claude Code, expect
about 1/25 of that in session time (≈ 20 min per estimated day), plus machine time for model runs and
the owner's reviews; the data is in [research/estimates.md](research/estimates.md).

| # | Scope | Builds on | Size | Done when |
|---|---|---|---|---|
| M13 ✓ | Names found by a local NER model and masked, not only listed names (built and tested live with GLiNER and with a local model) | DESIGN.md §11, py-worker | 2–3 days | a German email naming unlisted people and companies (including forms like "Annas") reaches Claude with every name replaced, and the answer reads with the real names |
| M14 ✓ | Deep research asks clarifying questions before it plans | DESIGN.md §8 | ~1 day | a vague question gets 2–4 questions with suggested answers; answering or skipping them shapes the plan |
| M15 ✓ | Semantic extraction: entities, relations, glossary, taxonomy, graph view | M13, DESIGN.md §5, DESIGN.md §12.2 | 2–3 weeks | from ten library files: a glossary and a taxonomy with page citations, a graph you can browse, and a chat that answers from the graph |
| M16 ✓ | Ontologies, Obsidian vaults, named graphs and snapshots (the wiki moved to M44) | M15 | ~1 week | an imported SKOS vocabulary steers extraction; a vault's links show in the graph; new notes are written back after review |
| M17 ✓ | Research workspace: a tree of questions you and the model edit, run and answer, starting from a selected part of a knowledge graph | M14, M15, M16, M42, DESIGN.md §8 | 1–2 weeks | a project holds a question tree; the model suggests sub-questions, each runs on its own, and the report is built from the answered tree |
| M18 ✓ | Hooks and hard rules; tools from OpenAPI specs | DESIGN.md §10, DESIGN.md §3.4 | 4–6 days | a rule blocks a tool call that matches it, even when the model insists; an API added from its spec is callable with approval |
| M19 ✓ (v1) | Notebook canvas: Python cells in the browser (Pyodide), then a sandboxed runner and background scripts | DESIGN.md §12.2 | 3–5 days (v1) | a model-written notebook runs in the canvas on an attached CSV and keeps its outputs per version |

### M13 Named-entity detection for masking

*Built 2026-11-28; see DESIGN.md §11 "Name detection (M13, as built)" for what was built and how it differs.*

Today names are masked only when they're listed in `pseudonyms.yaml`; a local model can suggest
names (`POST /api/pseudonyms/suggest`), but nothing finds them at send time.

- **Detector:**
  - A py-worker endpoint `POST /ner` running a GLiNER multilingual model on the CPU (downloaded
    once).
  - Labels are free text, so person, organization, location and project-defined labels such as
    "client" or "product" work without training.
  - Without the worker, it falls back to the local model (the existing suggest call), else masking
    stays list-only and the Mask menu says so.
- **When:** for chats with **Names** on and an online model, on new text only: the user message,
  extracted attachment text, tool results and pinned documents. Results are cached by text hash, so a
  long chat isn't scanned again.
- **What happens to a find:** it gets a stable placeholder in the `masked_values` registry (so
  `PERSON_7` is the same person across chats) and is masked like a listed name. The surface form the
  model saw ("Annas") is matched, and listed names also match a small set of inflections (German
  genitive -s, English possessive).
- **Review:** the composer shows "3 new names masked" with each one: keep masking it automatically,
  add it to `pseudonyms.yaml` (with its kind and aliases), or never mask it (a stoplist, for public
  names such as "Lisbon" that only add noise).
- **Limit stated in the UI:** detection lowers the risk but can miss names; the list remains the
  guarantee.

### M14 Clarifying questions for deep research

Before planning, the research model returns up to four questions, each with a suggested answer
(scope, time range, region, depth, what the report is for). They show in the research card; you
answer, accept the suggestions or skip. The answers go into the plan prompt and the job's `input`,
so a resumed job keeps them. `research.clarify: auto | off` in config.yaml; `auto` skips the step
when the question is already specific (the model says so).

*As built (2026-11-29).*

- **Clarify call:** in the research engine a new run with `clarify` makes one model call first
  (`clarifyPrompt`).
  - The reply is JSON `{"specific": true}`, or 2–4 questions, each with a suggestion written as the
    answer itself ("Europe, 2020 to today").
  - Questions pause the run in a new status, `awaiting_answers`, with `clarify.questions` in its
    state.
  - An unreadable or failed reply plans without asking.
- **Card:** shows the questions with the suggestions filled in.
  - **Start research** sends what's there (a cleared field leaves that question open).
  - **Skip the questions** sends none.
- **Resume:** `POST /api/ext/research/:id/resume` takes `{answers}` or `{skip: true}`.
  - The job stores the questions and answers in its input, so a resumed run doesn't ask again.
  - `answersNote` puts the answered ones into the plan prompt and the report prompt.
  - A run that paused for answers still stops for plan review when `reviewPlan` is on.
  - Asked only for new runs; the chat composer has no way to answer them (only the card).
- **Tested:**
  - **Verified** on the test instance with a local model (flint:40b, DuckDuckGo): "Research
    electric cars." got four questions (scope, region and time, depth, purpose).
  - With the region changed to "Portugal, from 2020 to today", both sub-questions of the plan were
    about passenger cars in Portugal since 2020, and the report said what it found for Portugal and
    where the sources only had global data.
  - "Research heat pumps." skipped went straight to a general plan.
  - The first wording made the model write suggestions as "Assume …", so the prompt now asks for
    the answer itself.
  - 320 tests pass (four new for the engine, two for jobs: answered, skipped, with plan review).

### M15 Semantic extraction and the knowledge graph

You pick the content (library files or folders, attachments, canvas documents, a chat) and,
optionally, reference ontologies or a term list; myllama extracts entities and relations, each tied
to where it was found.

- **Store** (SQLite, new migration):
  - `kg_entities` (label, type, aliases, description, project).
  - `kg_relations` (source, predicate, target, confidence).
  - `kg_mentions` (entity or relation → a library chunk, upload, message or document version, with
    the character range).
  - `kg_schemas` (classes and predicates, imported or defined).
  - Every fact keeps its sources, like library citations.
- **Extraction:** M13's detector finds spans; a model pass (local by default, masked when online)
  types them and proposes relations, limited to the schema's classes and predicates when one is
  given. Runs as a background job like library indexing, with progress and a budget.
- **Entity resolution:** the same thing under several names is merged by normalized label, aliases
  and embedding similarity; uncertain merges wait for you to confirm.
- **Outputs:**
  - Glossary: a canvas document of terms, definitions and sources.
  - Taxonomy: a broader/narrower hierarchy (SKOS-like), as a nested list or a diagram.
  - Graph: a new canvas document type `graph`, an interactive view (Cytoscape.js) to filter by
    type, expand neighbours and open a mention at its page.
  - Export: Turtle, JSON-LD, CSV and GraphML.
- **In chats:** built-in tools `graph_search` (entities by name or type) and `graph_neighbors`
  (relations around one, with sources) let a model answer from the graph, the way `library_search`
  answers from text.

*As built (2026-12-01).* An extension, `knowledge-graph`; DESIGN.md §7 has the details.

- **Store:** its own tables (`kg_entities`, `kg_aliases`, `kg_relations`, `kg_mentions`, `kg_files`,
  `kg_schemas`, `kg_merges`, `kg_fts`), created by the extension, not a core migration (M34's rule).
  A mention is a character range in the file's extracted text, with its page.
- **Extraction:** one model call per ~6,000-character piece, JSON out. What the model names is kept
  only where the text names it (grounding), so made-up entities are dropped; a relation without its
  quote in the text counts half. Background runs with progress, Stop, a time budget, and resume per
  piece. The extension context gained read access to the library for this.
- **Entity resolution:** one entity per normalized name, aliases from the text; abbreviations and
  near-identical names wait as merge suggestions.
- **Outputs:** glossary and taxonomy as Markdown canvas documents with links to file and page; a
  `graph` document type drawn with Cytoscape.js (filter by type, find, click for sources, add an
  entity's relations); exports in Turtle and JSON-LD (SKOS), CSV and GraphML.
- **Chats:** `graph_search` and `graph_neighbors`, offered with the Library switch once the graph has
  entities; their sources show as Library sources.
- **Tested** on a test instance with ten of myllama's own docs (three as PDFs) and qwen3.8:27b: 21
  pieces in 20 minutes, 274 entities, 230 relations, 980 mentions (424 with a page), no errors, one
  merge suggestion (KG / Knowledge graph, correct). The glossary has 273 terms with file-and-page
  links, the taxonomy comes from 26 `part_of` and 3 `is_a` relations, and a chat with the library on
  answered "which libraries does the Python worker use" from the graph, citing ARCH.md.pdf pages.
- **Not built:** extraction from attachments, canvas documents and chats; spans from M13's detector
  first (grounding checks the model's names instead); embedding similarity for merges (comes with
  M31); a graph per project (one library graph, GAPS.md G9).

### M16 Ontologies, Obsidian and a model-kept wiki

- **Import:** SKOS, OWL and RDF in Turtle, RDF/XML or JSON-LD, plus CSV term lists. Imported classes,
  predicates and labels become a project's `kg_schemas` and steer M15's extraction, so labels use your
  terms; imported instances join the graph as entities.
- **Obsidian:** a vault added as a library root of type `obsidian`. Front matter, `[[links]]`, tags
  and aliases become entities and relations without a model. Write-back creates or updates notes in a
  folder you choose, always as a diff you approve, never touching notes you didn't allow.
- **Graphs and versions** (GAPS.md G9): more than one knowledge graph. A **named graph** has its
  files, its ontology (imported or edited, itself versioned) and the model that extracted it; M15's
  library graph becomes the first one. A graph can be frozen as a **snapshot**: a dated, read-only
  copy of its entities, relations and mentions, with the ontology version it used, while the current
  state goes on changing with updates. Research, documents and exports record the graph and snapshot
  they came from, so a result can be traced and redone.
- **Wiki:** moved to M44, its own milestone (2026-12-01): the largest part, and M16's done-when
  doesn't need it. Built in M44; see "M42–M44" below.

*As built (2026-12-01).* DESIGN.md §7 has the details.
- **Parsers as an extension:** RDF is read through an `rdf` contract that a new extension, `rdf`,
  provides with n3, rdfxml-streaming-parser and jsonld (remote JSON-LD contexts refused). The core and
  the knowledge graph don't depend on them; without the extension only CSV term lists import.
  Extensions can now use each other's contracts (`provided(name)`).
- **Ontologies:** OWL/RDFS classes and object properties become the schema; SKOS concepts and
  instances of the classes become entities kept without mentions; `skos:broader` builds the taxonomy.
  Each import of a name is a version; a graph uses one. Extraction lists the vocabulary terms a piece
  names, with their names and types, and joins what the model finds to them. Class and property
  hierarchies (`rdfs:subClassOf`/`subPropertyOf`, or `a < b` in the schema) steer the prompt, the
  type a merged entity keeps, type filters, the taxonomy and the exports. Not used: datatype
  properties and other OWL reasoning.
- **Named graphs and snapshots:** the library's graph stays in myllama's database; other graphs are
  their own database files; a snapshot is a read-only copy with its ontology version and model. One
  graph is marked for chats. Documents and exports say where they came from.
- **Obsidian:** a vault is any library folder with an `.obsidian` folder (no root type to set). Links,
  tags, aliases, `type`, `key:: [[X]]` fields and link-valued properties become entities and
  relations without a model; changed notes are read again by Update. Write-back proposes notes into a
  folder, unticked, with a diff each, and only ever changes notes myllama wrote and you didn't touch.
- Tested on a test instance: a six-term SKOS vocabulary joined five mentions of "extension" and one
  each of "Claude" and "knowledge graph" from `extensions.md` (llama3.1:8b); a three-note vault gave
  five entities and seven links; a snapshot showed read-only with its ontology and model; one
  proposed note was written after review.

### M17 Research workspace

A project tab with a tree of research questions. Each question has a status, notes, a model and a
budget. The model suggests sub-questions and follow-ups (from the plan or from findings); you accept,
edit, reorder or add your own. Each question runs as its own research job; its findings are cited
claims attached to the question and, after M15, linked to entities. A synthesis job writes the report
into the canvas from the answered tree. Clarifying questions (M14) apply per question.

**The graph as the basis.** Deep research starts from a selected part of a knowledge graph, not from
nothing. Which part depends on what the research is for, so a project sets a default: the graph and
snapshot (or its current state), the entity types and predicates, the files, and how many steps
around the entities a question names. A deal room, say, starts from the parties, contracts and
obligations of its deal-room graph; a literature review from methods and papers. One run can change
the default. The planner gets the selection (entities, relations, where each was found), anchors
sub-questions on its entities, and the workers search the library, with the graph's other names, as
well as the web (they already search the library when it's on). The report cites graph places and library passages
next to web pages, and records the graph and snapshot it started from.

*As built, first part (2026-12-01):* the graph as the basis. DESIGN.md §8 has the details.
- **Contract:** the knowledge-graph extension provides `knowledgeGraph.basis(question, {projectId,
  choice})`; the research extension calls it when a run with the Library on starts and keeps the
  result in the job, so a resumed run starts from the same part.
- **Project default:** the project page's Research basis section (from the knowledge-graph extension)
  sets the graph and snapshot, entity types (narrower ones included), predicates, library files as
  folders or globs, steps around (0–2) and at most how many entities, with a preview for a question.
  It is kept in the project's `knowledge-graph.yaml`, next to its other files.
- **One run:** a choice next to the Research switch: the project's (or, outside projects, what the
  question names in the chats graph), another graph, or no graph.
- **In the run:** the planner gets the part and anchors sub-questions on its entities; each worker
  gets the lines about what its sub-question names, to check; the report's first section is the
  graph part, its places numbered first among the sources; the card says where it started from.

*As built, second part (2026-12-01):* the question tree.
- **A Research tab per project** (an extension view next to Settings): questions with notes, a model
  and limits (minutes, cost, sub-questions), nested and ordered (up, down, in, out), kept by the
  research extension (`research_questions`).
- **Each question runs as a research chat in the project**, started through the normal send
  endpoint with its parent questions and notes; so clarifying questions (answered in the chat or
  skipped from the tab), plan review, steering, resume and the project's graph basis work as in any
  run. The tree reads each run's state from its chat.
- **Suggestions:** the model proposes sub-questions for an open question and follow-ups for an
  answered one (from its short answer), shown as suggestions to accept or dismiss.
- **One report from the tree:** the answered questions' reports, merged under their questions with
  one numbered source list, become a cited report in a project document (a new version each time).
- **Claims and entities:** an answered question's report is split into claims, its cited
  sentences, each with its sources and the graph entities it names; the tab lists the entities
  across all findings, and picking one shows every claim about it, by question.
- **Run branch:** starts every question under one that has no finished run, without clarifying
  questions. At most two research runs go at once anywhere in myllama; the others wait as "queued"
  and start when one ends (a waiting run can be stopped).

### M18 Hooks, hard rules and tools from APIs

*As built (2026-11-28).*

- **Rules:**
  - Rules are in `rules.yaml` (not `hooks.yaml`), a project's `rules.yaml` and a skill's folder
    `rules.yaml` (not front matter; read each time, active while the chat's path loaded the skill by
    `/skill` or `load_skill`).
  - `rules.ts` parses and validates them (event × action, regexes, rewrite needs match and replace).
  - `features/rules.ts` answers the hooks:

    | Hook | Behaviour |
    |---|---|
    | `before_send` | In the reply's model call, before masking, so rules see real values; each rule shows once per answer; a block ends the answer with "Not sent: …". |
    | `before_tool` | Block → a denied call marked `blocked`, the model told not to retry another way; ask → approval even for `auto` tools, with the rule's message; rewrite → arguments. |
    | `after_tool` | Block withholds, rewrite redacts. |
    | `after_answer` | Notes, added before the answer is saved. |

  - Firings are `{type: "rule"}` parts shown as rows; the last 200 are in `GET /api/rules`.
  - Commands run with `/bin/sh -c` in `~/.myllama`, the event as JSON on stdin, exit 2 = deny, stdout
    JSON = `{decision, message, arguments, text}`, other failures are reported and let the turn go
    on.
  - The hook bus gained result-returning calls (`beforeSend`, `gate`, `afterTool`, `afterAnswer`) and
    `extra_tools` / `tool_impl` for tools that change while running.
- **APIs:**
  - `apis.ts` reads OpenAPI 3 (JSON or YAML, local `$ref`s), one tool per operation
    (`api__<api>__<id>`, ≤64 characters), parameters and JSON body as the tool's schema, auth none |
    bearer | header | query from `${keychain:api-<name>}`.
  - GET/HEAD default to `auto`, others to `ask` (a tool's new `defaultPolicy`), config.yaml `tools:`
    overrides per operation.
  - Specs from URLs are cached in `data/apis/`.
  - Selected per chat as `api:<name>` in the Tools menu; agents get them as host tools.
- **Tested:** live.
  - A block rule stopped web_fetch twice when the model retried with another URL.
  - An ask rule made the calculator wait for approval.
  - before_send blocked a message with a password and a note made the model answer in German.
  - Claude listed and added notes through a local API (adding asked first) and was blocked from
    deleting one by a rule.

- **Hooks:** rules in `hooks.yaml` (or a skill's front matter, active while it's loaded, or a
  project's) on `before_send`, `before_tool`, `after_tool` and `after_answer`, matched by tool, skill,
  project or a regex. Actions: block with a message the model sees, require approval, rewrite (regex),
  or run a command you configured, which gets the event as JSON and answers allow, deny or a change.
  They're enforced by myllama, so a model can't argue past them; every firing shows in the answer.
- **APIs:** add an OpenAPI 3 spec (file or URL) in Settings → Tools. You choose the operations;
  each becomes a tool with the API's auth from the secret store (bearer, header or query key).
  Defaults: `GET` calls `auto`, everything else `ask`. They're treated like MCP tools for masking.

### M19 Notebook canvas and scripts

- **v1:** a canvas document type `notebook` with Markdown and Python cells. Cells run in the browser
  with Pyodide in a Web Worker: no access to your files or the network beyond what you hand in
  (attachments, library files, a URL you allow). Outputs (text, tables, charts) are saved with the
  version. Models write and edit cells like other canvas documents.
- **Later:** a `run_python` tool that runs on this machine with uv in a macOS sandbox (no network
  unless allowed, writes only to a scratch folder), so models can execute code during an answer; and
  scheduled background scripts, which need a job scheduler (also the base for scheduled automations).

*As built (v1, 2026-11-29).*

- **Extension:** `extensions/notebook`, on a branch of its own (`m19-notebook`).
  - A notebook is a Markdown document of type `notebook`: its ```python fences are the code cells,
    so models write and edit it with the canvas's `<document>` and `<edit>` tags.
  - The extension describes the type through the `context` hook (`canvasTypes`, new), which the
    canvas instructions append.
- **Core additions:**
  - The `notebook` document type.
  - The `documentViews` slot through which an extension shows a document type in the canvas (with
    Markdown as the fallback when the extension is off).
- **Running:**
  - Pyodide 314.0.8 (Python 3.14) from cdn.jsdelivr.net, in a Web Worker in a hidden iframe
    sandboxed without same-origin; its CSP allows only the CDN.
  - The app reads the chat's attached files and posts them in (`/data/<name>`).
  - One kernel per notebook while the page is open, variables carried over, **Run all** stops at the
    first error, **Restart** starts afresh.
  - A cell's printed output, its last value (DataFrames as tables, up to 200 rows), its matplotlib
    figures as PNG and its errors (with the cell's own lines) are its output.
- **Outputs per version:**
  - The extension's own table `notebook_outputs` (one row per version,
    `GET`/`PUT /api/ext/notebook/outputs/…`).
  - Outputs match cells by index and a hash of the code, and a cell whose code is unchanged shows
    another version's run, marked, until it runs again.
- **Deviations:**
  - Library files and allowed URLs aren't handed in yet, only the chat's attachments.
  - The model doesn't see the outputs.
- **Tested:**
  - **Verified** on the test instance: with a synthetic `sales.csv` attached, a local model
    (flint:40b) wrote a notebook of four cells reading `/data/sales.csv`.
  - Run all loaded Pyodide and pandas (about 8 s) and showed the data and the totals per region as
    tables; the third cell failed with the model's own `KeyError: 'region'`, and Run all stopped
    there.
  - The model then tried to call a tool named `edit` instead of writing the `<edit>` tag, so the fix
    was made by hand in the canvas: version 2 showed the unchanged cells' version-1 results marked,
    then ran completely (a 12-month table and the chart), while version 1 kept its error.
  - A sandbox check notebook couldn't reach myllama's API (through the app or the server's port) or
    another website, saw only `sales.csv` in `/data` and no host folders.
  - 14 new tests (cells, outputs, the server routes, the canvas instructions).

---

## 3. Milestones M20–M27 (planned 2026-11-28)

Collected on 2026-11-28 (second batch). Order: **M20 first** (the structure), then M18 (its hooks
become the bus), M21 with sub-chats, M15–M17 with **M27 as their test case**, then M22. M23–M26 fit
anywhere. The order since 2026-11-29 is in §5.

| # | Scope | Builds on | Size | Done when |
|---|---|---|---|---|
| M20 ✓ | Modular core: feature modules, hook bus, service supervisor (no new behaviour) | ARCH.md §2 | 3–5 days | every feature loads from `features/`; masking, memory and the library run on the hook bus; all tests pass unchanged |
| M21 ✓ | Context engine: rules kept through compaction, summary preferences, on-demand retrieval with handles, a retrieval trace, per-project retrieval policy, an outside store per chat; sub-chats | M20, DESIGN.md §3 | 2–3 weeks | a chat over a 500-file folder answers with a few pulled sections instead of pinned files, shows what it pulled, and a hard rule survives three compactions |
| M22 ✓ | Agent workspace and orchestration: file tree and terminal, more tools, goals, sub-agents with their own context, fixed workflows, guardrails | M20, M21, M18, DESIGN.md §1.5 | 2–4 weeks | a "read 50 files and summarize each" sub-agent returns summaries to the main chat; a workflow file runs the same steps twice with the same trace; a guardrail stops a command outside the folder |
| M23 ✓ | Annotations and marks: highlights and notes on messages, tags and colours on chats | DESIGN.md §2.4 (stars), DESIGN.md §2.5 (search) | 2–3 days | a highlighted passage with a note is found by search and listed per tag |
| M24 ✓ | Conversation mode: hands-free voice (speech detection, answers read while they stream, talking over an answer steers it); better local voices | DESIGN.md §2.7, DESIGN.md §2.3 | 3–5 days | a spoken back-and-forth of five turns without touching the keyboard, with one interruption that steers |
| M25 ✓ (without images) | More multimodal: GGUF models from Hugging Face (also with vision), text-to-image and image-to-image, text-to-audio | M20 services, DESIGN.md §1.2 | 1–2 weeks | a vision GGUF pulled from Hugging Face describes an image; an image generated and then edited shows in the chat and the canvas |
| M26 ✓ | An OpenAI-compatible endpoint for other apps | DESIGN.md §1, DESIGN.md §3 | 3–4 days | an editor using `http://localhost:7331/v1` chats through the Claude subscription with a project's prompt and masking applied |
| M27 ✓ | Project templates for research strategies; first: due diligence on a deal room | M15–M17, M21, M22 | ~1 week | a new project from the template indexes a deal-room folder, classifies its documents, extracts parties, dates and obligations with sources, fills a risk checklist and writes a cited report |

### M20 Modular core

*As built (2026-11-28).*

- **Kernel:**
  - `index.ts` now builds a kernel and loads 17 features from `features/` (settings, projects,
    canvas, stats, uploads, library, skills, mcp, memory, privacy, voice, stars, chat-search,
    ollama, research, agents, chat), each declaring `init`, `hooks`, `tools`, `services` and
    `routes`.
  - Optional ones (memory, privacy, voice, stars, chat-search) can be left out with
    `features.disabled`.
- **Hook bus:**
  - Masking answers `privacy` / `privacy_parts` (the chat, the context view, compaction, citation
    checks and research get their name map from it).
  - Memory adds to `context` and `offer_tools` and registers `remember`.
  - The library registers `library_search`.
  - The chat calls `before_tool` (a block becomes a denied call the model is told about),
    `after_tool`, `after_answer` and `before_compact`; nothing subscribes to these yet (M18 will).
- **Tools:** built-in tools can be registered by features (`registerTool`) and say themselves
  whether they run locally (`local`, which replaced the `LOCAL_TOOLS` list) and why they're
  unavailable.
- **Services:** the Python worker and MCP (managed, restartable), whisper.cpp (command), Ollama,
  Claude Code, Codex and Vibe (external), shown in Settings → Services with the features list.
- **Found on the way:** a restarted worker's old process could null the new one when it exited (and
  leave orphans); fixed.
- **Not built:** (not done yet, still planned)
  - Each feature's config.yaml section and migrations living with it (the schema and migrations stay
    in `config.ts` and `db.ts`).
  - The library's search-first step on a hook.
  - UI slots in the web app.

Moves code without changing behaviour, feature by feature, each step with the full test suite.
Order: the hook bus and `Feature` contract; then memory, voice, stars and search (small, self-contained);
then masking and name detection (the `before_send` hook replaces wrapping the provider); then the
library, skills and MCP; then research and agent mode. The `Service` contract (start, health,
capabilities, install extras, restart with backoff, logs) takes over the Python worker first, then
whisper.cpp and the agent CLIs. A Services view in Settings shows each one's state. The frontend
gets matching slots (composer buttons, answer actions, settings tabs, header menus) so a feature's
UI lives with it.

### M21 Context engine

*As built (2026-11-28).*

- **Kept:**
  - `keptFrom()` collects `rule:` lines of user messages (also `regel:`, `règle:`, `regla:`) and
    messages marked Keep (`nodes.kept`, migration v21, `PUT /api/nodes/:id/keep`) from the
    summarized part, after what earlier summaries kept, into `CompactionInfo.kept`.
  - The summary segment ends with a "Kept word for word" block.
- **Summary preferences:**
  - `project.yaml summary: {keep, maxWords, model}` go into the summarizer's prompt.
  - The model takes precedence over `compaction.model`.
- **Retrieval:**
  - `conversations.retrieval` (v21), else `project.yaml retrieval: {mode, budget}`; eager is the
    default and changes nothing.
  - In lazy and hybrid the pinned project documents not sent whole and big attachments (`handleOver`:
    0 or 2,000 tokens) become handles, listed in a "Documents you can read from" segment (`handles`)
    or as attachment stubs.
  - `retrieval.ts` has the outline (markdown headings, page ranges from `<!-- page N -->` markers),
    `findSection` (§n = outline position; a bare number or "Section n" = a heading numbered so), and
    the tools `list_documents`, `outline`, `read_section`, `read_pages`.
  - A `DocSource` per turn joins library files (`Library.docList()` with token sums; only when the
    chat uses the library), project documents, attachments and the scratch store.
  - Reads and library passages count against the turn's budget (`ToolResult.pulled` →
    `ToolCallRecord.pulled`, `ReplyParams.retrieval`); reads past it are refused with a message.
- **Scratch:**
  - Table `scratch` + `scratch_fts` (v22).
  - `web_fetch` keeps pages there in lazy/hybrid and returns the first 3,000 characters with a
    handle.
  - Tools `save_note`, `search_scratch`.
- **Trace:** `RetrievalTrace.tsx`, a vertical graph from the tool rows.
- **Sub-chats:** `delegate` (`chat/subchat.ts`).
  - Runs up to six rounds on the same masked model call with the tools whose policy is `auto` among
    the reading and search tools, an empty context, its own budget.
  - Only the text comes back, its steps in the row's summary.
  - Not offered to agent providers.
- **Tested:**
  - Three compactions kept a `rule:` and Claude followed it afterwards.
  - A 504-file library (a generated deal room) answered with 4 searches (≈19k of a 20k budget) and
    found all six change-of-control clauses correctly.
  - A local model (Qwen 3.8) delegated reading two sections and reported correctly (which showed
    "section 4" meant the heading, now handled).
- **Not built:**
  - Embeddings for scratch search (keyword only).
  - A "Documents" choice for a chat before its first message.
  - The "find the best" idea (GAPS.md).

The context window becomes a **view** on a larger store, filled by policy instead of all at once.

- **Kept rules.**
  - Lines marked as rules (in AGENTS.md, a project prompt or a chat: `rule:` or a pinned message)
    are never summarized away.
  - Compaction keeps them word for word, whatever their age, overriding the keep-recent rule.
- **Summary preferences.** Per project: what a summary must keep (decisions, numbers, open
  questions, names), how long it may be, and which model writes it.
- **On-demand retrieval.** Instead of pinning whole documents, the model gets handles: a file tree,
  document outlines, `read_section(doc, heading)`, `read_pages(file, from, to)`, search tools. It
  pulls what the current step needs. Pinning stays for what must always be there.
- **Retrieval policy.** Per project and chat: eager (pin), lazy (handles only) or hybrid (pin small,
  handle large), with a token budget for pulled content per turn.
- **Retrieval trace.** Each answer shows what it pulled, in order, as a small graph (question →
  searches → sections read → claims), next to the context meter.
- **An outside store per chat.** Downloads, fetched pages, notes, intermediate results and
  embeddings made on the fly live in a scratch area the model can list, search and read, but which
  isn't in the context until read.
- **Sub-chats.** A step can be handed to a sub-chat with its own context (a question, the handles it
  may use, a budget); only its result comes back. Shared with M22's sub-agents.

### M22 Agent workspace and orchestration

*As built (2026-11-28).*

- **Workspace tools** (`workspace.ts`): agent mode for any model that calls tools and runs
  myllama's loop.
  - Tools: `list_files`, `read_file`, `search_files` (JS walk, skips .git, node_modules…),
    `write_file`, `edit_file` (unique match, diff in the result) and `run_command` (`sh -c`, 120 s
    default, 600 max).
  - Writes and commands default to `ask` (`BuiltIn.defaultPolicy`).
  - Paths are resolved through links and the nearest existing parent and must stay in the folder.
  - 40 rounds (`AGENT_MAX_ROUNDS`).
- **Guardrails** (`guardrails.ts`, config.yaml `guardrails`): `checkCall` for:
  - the folder (+ `folders`);
  - commands (built-in deny list, `deny`/`allow` globs, absolute paths, `~` and `cd ..` outside the
    folder; programs under /usr, /bin, /opt/homebrew and temp folders are allowed);
  - hosts (`web_fetch`, Claude's WebFetch).
  - It runs on the hook bus (`before_tool`) for myllama's tools and through `AgentRequest.guard` →
    Claude Code's PreToolUse hook (deny with a reason) for its own.
  - A block is a "Guardrail" rule row.
  - `overBudget` (tokens, minutes, dollars via pricing) ends an answer with a last turn to wrap up.
  - Codex and Vibe have no per-call hook.
- **Sub-agents:** `delegate_each` (`chat/subchat.ts`, `pool` of 3) over items, results kept as a
  scratch item.
- **Workflows** (`workflows.ts`, `ReplyTurn.runWorkflow`):
  - YAML in `workflows/` (a project's first), inputs with defaults, steps `tool`+`args` or `prompt`
    (+`tools`, `model`), `each:` over `{{steps.x.lines}}` or a list, templates `{{inputs.x}}`,
    `{{steps.x.output}}`, `{{item}}`.
  - Prompt steps are helpers at temperature 0.
  - Every step a row, the last output the answer, `ReplyParams.workflow` the trace.
  - `/workflow name k=v`, suggested in the composer; `GET /api/workflows`.
- **Goals:** `/goal [--tokens N] [--minutes M] [--usd D] …`.
  - Adds a note to keep working until done and report "Goal reached." / "Goal not reached.", 40
    rounds, the goal's budget over the guardrails'.
  - The prefix is stripped from what the model reads.
- **Workspace pane** (`WorkspacePane.tsx`, header **Files**):
  - File tree and viewer.
  - The agent's commands (from the chat's rows, after each answer).
  - Your own commands (`POST /api/conversations/:id/workspace/run`, non-interactive, 120 s; no PTY,
    so no interactive programs).
- **Tested:**
  - A guardrail stopped Claude's `ls ~/Documents` (Claude then said so and ran `ls` in the folder).
  - Qwen 3.8 listed 50 files and summarized each through `delegate_each` in 218 s, then named the
    highest fee correctly.
  - A workflow ran the same three steps twice with the same trace and the right largest fee.
  - A `/goal` produced a correct, sorted summary file in 53 s.
- **Not built:**
  - A real terminal (PTY).
  - Live updates of the agent's commands in the pane while it streams.
  - Guardrails inside Codex and Vibe beyond their sandboxes.

- **Workspace:** a file tree of the agent's folder and a terminal pane beside the chat (the user's
  shell in that folder, and the agent's commands as they run).
- **Tools and goals:** more built-in tools (fetch, file search, diff, run a test command) and a goal
  field: "find X using these tools until Y" with a budget, the agent choosing the steps.
- **Sub-agents:** tasks split off with their own context and tools. First case: a research sub-agent
  reads 50 files of a data room and returns summaries (or embeddings) to the orchestrating chat.
- **Fixed workflows:** steps written as a workflow file (inputs, steps, which model or tool, what
  passes on), run the same way each time, with a trace of each step that can be read and re-run.
  Explainable where an agent choosing its own steps isn't.
- **Guardrails:** M18's hooks plus allowlists (folders, commands, hosts), budgets (tokens, time,
  money) and required approvals, enforced on the bus for agents, workflows and chats alike.

### M23 Annotations and marks

Select text in a message to highlight it and add a note; tag chats and give them a colour. Notes and
tags are searchable (FTS, DESIGN.md §2.5), listed on a Notes page per tag, and exportable with the chat.

*As built (2026-11-29).*

- **Storage:**
  - A highlight (`annotations`, migration v23) is stored as its **quote and which occurrence** of it
    in the message's text, not as DOM offsets, so it survives re-rendering and a different theme.
  - It is painted with the **CSS Custom Highlight API** (`::highlight(ml-green)` …), which leaves
    React's DOM alone, and repainted when the messages change.
- **Making a highlight:**
  - Selecting text in an answer or your own message (snapped to whole words) shows five colours and
    *Note…*.
  - Clicking a highlight opens its note, tags and colour, or removes it.
  - Tags are lower case, without `#`, words joined by `-`.
- **Search:**
  - Notes are indexed in `annotations_fts` (quote, note, tags), and chat search returns them as
    **Note** hits; a chat's own tags are matched too.
  - Chats get tags and a colour in the header (a dot in the sidebar, with the note count).
- **Notes page:**
  - Groups highlights by tag (a highlight with two tags shows under both).
  - `/notes?tag=x` lists one tag with the chats tagged with it, and both export as Markdown.
  - *Export with notes* writes the chat's active path with each message's highlights after it.
- **Tested:**
  - Verified on the test instance: a highlight made by mouse, with a note and tags, was found by
    search ("board memo"), listed under #todo, and exported with the chat (`notes.test.ts` covers
    the same).

### M24 Conversation mode

Voice step 2 and 3 of DESIGN.md §2.7: speech detection (Silero VAD in the worker or the browser) to know when
you stop; answers read sentence by sentence while they stream; speaking while it answers steers or
queues (as ⌘↵ and Enter do); a clear listening / thinking / speaking state. Better local voices
(Kokoro in the worker) as a choice next to the system voices.

*As built (2026-11-29).*

- **Listening** (`listen.ts`):
  - The microphone (echo cancellation, noise suppression on) feeds an AudioWorklet.
  - `SpeechDetector` compares each 21 ms frame's loudness with a noise floor it keeps learning (a
    steady noise with no pause for 30 s becomes the floor).
  - A turn starts with 90 ms of sound within 135 ms, ends after 900 ms of quiet, and is dropped
    under 350 ms.
  - It is sent as 16 kHz WAV with 600 ms from before the start.
  - Silero runs in whisper-cli (`--vad`, when a `ggml-silero-*.bin` is next to the Whisper model)
    rather than in the browser, so no model is downloaded into the page.
- **Reading** (`speech.ts`):
  - A `Reader` takes the answer as it grows, splits `speakable()` text into sentences (a full stop
    ends one only before a space), and reads all but the last until the answer is final.
  - It picks the voice once from the first 80 characters.
  - Kokoro (`kokoro-onnx` in the worker's `tts` extra, model files in `~/.cache/kokoro`) makes each
    sentence as WAV while the one before plays (about 6× real time here); it is used for the
    automatic voice where it speaks the language.
- **The loop** (`useConversation`): listening → hearing → transcribing → thinking → speaking →
  listening.
  - Turns go out with `spoken: true`, which drops the canvas instructions and adds a *Conversation
    mode* section to the system prompt (plain spoken sentences, answer first, short unless asked);
    as a separate message after the question it made models answer the note instead.
- **Talking over an answer:**
  - While an answer is read, detection is stricter: it learns the speaker's level in the first 600
    ms and then needs 8 dB more, 240 ms of sound within 360 ms (speech dips between syllables), and
    a transcript mostly made of words just read counts as echo.
  - Talking over a running answer steers it (`POST /nodes/:id/steer`); reading holds until the
    answer's steering mark appears, then goes on from there, so the rest of the old answer isn't
    read.
  - Over an answer that is only being read, it stops and sends.
  - "Stop" stops reading.
  - A short answer can arrive whole as it finishes, so the end of an answer is read from the saved
    node.
- **Tested:**
  - **Verified** on the test instance with recorded speech (macOS `say`) fed in as the microphone:
    five turns with Sonnet 5.5 and no keyboard.
  - A spoken "Make the keeper a cat instead." steered the story mid-answer, the next answer knew the
    keeper was a grey tomcat, and all 21 sentences were read with Kokoro.
- **Not built:** not verified: a live microphone with speakers in the room (echo).

### M25 More multimodal

- **GGUF from Hugging Face:** pull by `hf.co/<user>/<repo>:<quant>` through Ollama (which supports
  it), with the vision projector for multimodal models; shown in Local models with their size and
  capabilities.
- **Images:** text-to-image and image-to-image through Ollama image models (flux2-klein is installed
  here), as a tool and a composer mode; results in the chat and as canvas documents with versions.
- **Audio:** text-to-audio (speech through Kokoro; sounds or music where a local model exists),
  played in the answer and saved as an attachment.

*As built (2026-11-29), without images.*

- **GGUF from Hugging Face:** Settings → Local models → From Hugging Face.
  - Takes a repository (`user/repo`, its huggingface.co address or `hf.co/…`) and lists its GGUF
    quantizations with their sizes, counting a model split into several files once, and whether it
    has a vision projector ("sees images (+593 MB projector)").
  - **Pull** starts the usual Ollama pull of `hf.co/<repo>:<quant>`, which brings the projector
    along.
  - Only the file list is read from Hugging Face (`GET /api/ollama/hf?repo=`,
    `apps/backend/src/huggingface.ts`); a private, missing or safetensors-only repository says so.
  - Installed models already show their capabilities, so a pulled vision model shows "vision".
- **Audio:**
  - A `text_to_speech` tool in the voice extension, offered while Kokoro can speak, makes a WAV with
    Kokoro (the voice from the language asked for, or the one named) and keeps it as an upload of
    the new kind `audio`.
  - Tool results can now carry files (`ToolResult.files`, `ToolCallRecord.files`,
    `ctx.uploads.add`), and the answer plays them.
  - Sound files a user attaches are kept as audio too, and models are told they can't listen to
    them.
- **Deviations:**
  - Images are deferred to M36: this Mac's Ollama (0.40.17-rc3) answers `POST /api/generate` for
    `x/flux2-klein:9b` with 400 "image generation models are not currently supported", and Ollama
    documents image generation only for its command line (experimental, no editing).
  - No sounds or music: there's no local model for them here.
  - The vision GGUF wasn't pulled (no download), so "describes an image" is untested; the lookup was
    tried against Hugging Face's API.
- **Tested:**
  - **Verified** on the test instance: a local model asked for a French sentence as audio called
    `text_to_speech`, which made a 3.5 s WAV with `ff_siwis` that plays in the answer (`audio/wav`,
    inline).
  - The first try failed every time ("Speech isn't available: Kokoro needs the Python worker."):
    the availability check read Kokoro's `null`, which means it can speak, as missing; fixed.
  - Looking up `https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF` listed Q4_K_M 1.1 GB,
    Q8_0 1.9 GB and F16 3.6 GB with the 593 MB projector.
  - 12 new tests.

### M26 OpenAI-compatible endpoint

`/v1/chat/completions` and `/v1/models` on localhost, with a key per client. A client picks a model
and optionally a project (`model: "project/<id>/claude-code:sonnet"`), so its prompt, skills,
library and masking apply. Usage is recorded under the client's name. Since this opens the API to other apps before
the review in M28, M26 also brings M28's launch token for myllama's own frontend.

*As built (2026-11-29).*

- **Extension:** `openai`, on its own branch.
  - `GET /v1/models` and `POST /v1/chat/completions` (OpenAI's format, streamed or not, images as
    data URLs, the app's own tools passed through) at `publicPath: "/v1"`, a new place for endpoints
    other programs call, outside the launch token.
  - Settings → Other apps adds an app with an optional project and shows its key once (only a hash
    is kept).
  - A request gets the project's system prompt (`ctx.prompts.system`), its masking for that provider
    (`ctx.privacy.forRequest`), the budgets and the model's options.
  - Usage is recorded as kind `api` with the app's name (migration v24, `usage_events.client`) and
    counted per app.
- **Launch token** (core, `launchToken.ts`):
  - Kept until renewed, as you chose.
  - `/api` needs its cookie (HttpOnly, SameSite=Strict, named after the server's port, a year), set
    by opening the link the server prints or `just open`.
  - Settings → Services → *Sign other browsers out* renews it.
  - After the release nobody has to see the link: the server opens it in the default
    browser when it starts, and a browser that isn't signed in has a Sign in button that makes the
    server open it again. Handing people a link and a terminal command was too much to explain.
- **Deviations:** myllama's own tools (skills, the library) aren't offered to these requests: the
  project's prompt, masking and budgets apply, its tools don't.
- **Tested:**
  - **Verified** on the test instance with the official `openai` JavaScript client (7.65) and the
    Claude Code extension added there (its terms accepted for the test, then withdrawn): `/v1/models`
    listed 44 models.
  - Asked to spell "Anna Schmidt" backwards in the Travel Planner project with masking on, Claude
    Haiku answered `]-1-_-N-O-S-R-E-P-[`: it saw only the placeholder.
  - Both answers ended with PINEAPPLE, as that project's AGENTS.md asks, and a streamed answer came
    in 6 chunks with its usage.
  - Both requests were recorded for the app (kind `api`, the project, subscription billing).
  - Without the link the page asked for it; with it the token left the address bar and the cookie
    stayed out of page scripts; `/api` without it and `/v1` without a key answered 401; renewing kept
    this browser signed in and refused the old token.
  - 12 new tests.

### M27 Research strategy templates for a deal room

A project template describes a research strategy: document types to recognize, what to extract
(with an ontology, M16), a question tree to start from (M17), a checklist, sub-agents to run (M22) and
a report layout. The first template is **due diligence on a deal room**: index the folder, classify
documents (contracts, financials, corporate, HR, IP), extract parties, dates, amounts, obligations,
change-of-control and termination clauses with page citations, fill a risk checklist, keep a Q&A log,
and write the report into the canvas. Masking (M13) applies throughout when online models are used.

*As built (2026-12-01):* a new `templates` extension.
- **Templates are files:** `template.yaml` with document types, an ontology file, the research
  basis, a checklist (items, criteria, escalation), seed questions and a report title. Built-in ones
  ship with the extension; your own go in `~/.myllama/templates/`. A project gets an editable copy.
- **Making a project:** the Templates page creates the project, adds the deal-room folder as a
  library folder, turns on the library for its chats and starts the steps.
- **Steps** (each can be run again): index, sort the documents (one model call per file), extract
  the project's own graph with the template's ontology and make it the research basis (a new
  `knowledgeGraph.setup` contract method), check the risks, seed the Research tab, write the report.
- **The checklist escalates** per item from the deal-room files to the web to a deep research run
  (started on the server through a new `researchWorkspace` contract), as far as the item allows,
  until an answer meets the criteria: a decisive status, enough sources, quotes found in their
  sources, enough confidence. Every attempt is kept and shown.
- **The report** is written into a project document: the model writes only the summary; the
  checklist, documents, parties and obligations are built from what the steps stored, with one
  numbered source list.
- **Not built:** sub-agents (M22) in a template, and a separate Q&A log (the project's chats and the
  Research tab serve as one).

---

## 4. Milestones M28–M35 (planned 2026-11-29)

Collected on 2026-11-29 from the known limits in the README, the gaps in [SEC.md](SEC.md) and the
open questions in GAPS.md: work that no earlier milestone covers. M34 came from the question whether
the modular monolith (M20) should load non-core features as packages.

| # | Scope | Builds on | Size | Done when |
|---|---|---|---|---|
| M28 ✓ | Security review and hardening: the review SEC.md lists, a launch token for the API, dependency audits in the checks | SEC.md | 3–5 days | every area in SEC.md's review order has findings with a severity and a fix or a GAPS.md entry; the API refuses a request without the token; `just check` fails on a dependency with a known vulnerability |
| M29 | Live provider check: the real Anthropic, OpenAI and Mistral APIs and a signed-in Vibe, costs against the dashboards, earlier thinking replayed to Claude | M3, M6, DESIGN.md §1 | 2–3 days | a test day on each provider totals within 5% of its dashboard; a five-turn Claude chat sends its earlier thinking back |
| M30 ✓ | Privacy coverage: images, street addresses and birth dates, files an agent reads itself | M13, DESIGN.md §11 | 1–2 weeks | a scanned letter reaches a cloud model with its names blacked out; addresses and birth dates are masked; a file read in agent mode reaches the model masked |
| M31 ✓ | Retrieval quality: a reranker, folder scopes, indexed project documents, long attachments indexed, audio attachments transcribed, a retrieval eval | M9, M21, DESIGN.md §5 | ~1 week | on a 30-question eval over the library the reranker puts more right sections in the top five; a chat scoped to one folder cites only that folder; an attached audio file is transcribed |
| M32 ✓ | MCP and skills complete: MCP resources, prompts, sampling and OAuth sign-in; skill switches per project, `@skill`, skill scripts | M10, GAPS.md G13 | ~1 week | an MCP server signed in with OAuth offers its resources and prompts in the composer; a skill turned off in one project stays on in another; `@skill` loads a skill |
| M33 ✓ | Everyday polish: titles written by the model, two answers streaming at once, ⌘K in the editor, pasted images, a YAML mode for config files, the canvas asking before it creates a document, a proposed prompt | DESIGN.md §2, §12 | 3–5 days | a new chat gets a written title; two chats stream at the same time; ⌘K rewrites a selection; a pasted image becomes an attachment; after an answer the composer shows a proposed next prompt in gray; Tab fills it in, Enter sends it, typing replaces it |
| M34 ✓ | Extensions as packages: a versioned extension API, UI slots, a manifest, non-core features moved into `extensions/` | M20, ARCH.md §2, GAPS.md G17 | ~1 week | voice, annotations, memory, research, API tools and stars load from `extensions/<name>` packages through the extension API only; one can be turned off in Settings and its UI is gone after a reload; all tests pass unchanged |
| M35 ✓ | Subscription providers as extensions: Claude Code, Codex and Vibe move out of the core into provider extensions the user adds at their own discretion and risk | M34, docs/research/open-source-licensing.md | 3–5 days | the core's `package.json` files list no `@anthropic-ai/claude-agent-sdk` or `@openai/codex-sdk`; with no provider extension added, the app runs on Ollama and API keys alone; `just extension add claude-code` adds it, and its first use asks the user to accept the provider's terms; Claude Code runs through the user's `claude` CLI |
| M36 | Images: text-to-image and image-to-image with Ollama image models (moved out of M25) | M25, Ollama serving image models over its API | 3–5 days | an image generated and then edited shows in the chat and the canvas, with versions |
| M37 ✓ | Agent memory, store: a memory graph with sources and history, a recall card per turn, memory tools, a `MemoryBackend` interface | DESIGN.md §3.4a, M21 | ~1.5 weeks | a fact stated in one chat is recalled in another, and a corrected fact keeps its history |
| M38 ✓ | Memory evaluation: a test set run through the API, a long-context control, a confidence estimate per answer | M37, M26 | ~1 week | the set runs unattended and reports accuracy and calibration per answer, with memory on and off |
| M39 ✓ | Memory extraction: facts proposed after each answer, held for confirmation, contradictions to an inbox | M37, M38, M15 | ~1.5 weeks | a fact stated in passing is proposed, confirmed in the inbox and recalled later, and M38 shows no loss |
| M40 ✓ | Episodes and reflection: summaries of compacted and finished chats, lessons drawn from them | M39 | ~1 week | a new chat in a project is told what was decided last time |
| M41 ✓ | Forgetting and export: decay, forgetting that follows sources, export of the store | M39 | ~4 days | deleting a chat removes what only it supported; the store exports as JSON-LD |
| M42 ✓ | Knowledge graph in chats: what a message names comes with what the graph knows; library searches use the graph's other names | M15, M37 | ~1 day | with the Library on, a model that calls no tools answers from the graph part, and a search for an abbreviation finds passages that only use the long form |
| M43 ✓ | Entities in answers and one extraction: names the graph knows are marked in answers (description and sources on hover, the graph around it on click); chats, attachments and canvas documents feed the graph through the extraction M39 builds | M42, M39 | ~1 week | an answer naming two entities shows both with their sources; a fact stated in a chat shows in the graph after confirmation, without a second extractor |
| M44 ✓ | Model-kept wiki (moved out of M16): one Markdown page per important entity, updated from new sources with citations, versioned like canvas documents | M16, M42 | ~1 week | a project's wiki page for an entity gains a cited paragraph after a new file mentions it, and an edit of yours survives the next update |
| M45 ✓ | Personal assistant: privacy kept under close control, answers it can explain, strict answers from a domain knowledge graph and ontology; integrations as extensions | M16, M17, M42, M30, M34 | 2–3 weeks | an assistant answers a domain question only from the graph and ontology, says which entities, relations and sources it used and what it didn't send online, and refuses what the graph can't support; one integration is added as an extension without core changes |
| M46 ✓ | API integrations learned once: the first time a service is needed, the model researches its API documentation, writes the integration, tests it and keeps it as a profile in structured memory; later chats use the profile | M37, M39, M32, M22 | ~1.5 weeks | asked for something a new service offers, the model reads its docs, builds and tests the calls (with your approval for anything that writes), saves the profile, and a later chat uses it without reading the docs again |
| M47 ✓ | Memory eval fixes: a date on every replayed turn, a guard against answers that repeat themselves, confidence asked apart from abstention | M38, M39 | 2–3 days | a fact from a replayed session carries that session's date and M38's temporal reasoning score is rerun; no answer in the set repeats its tail or shows `</think>`; an honest "I don't know" isn't scored as a confident miss |

### M28 Security review and hardening

Goes through the code in SEC.md's order: the API boundary (`security.ts`, routes), page fetching,
agent tools and guardrails, masking, rendering, uploads, dependencies. Each finding gets a severity
and either a fix with a test or a GAPS.md entry. Adds a token made at each launch that the frontend
sends with every request (the loopback binding and the Host and Origin checks stay), and `pnpm audit`
and `pip-audit` in `just check`. MCP servers and rule commands keep running with the user's rights;
the review decides whether a macOS sandbox profile for them is worth it.

M28 is built (2026-12-04). The review found 29 things across the areas, 3 high (a learned API's key
sent to another host, API calls reaching this Mac unasked, a document's script running in the print
view) and 9 medium; all of those are fixed, each with a test, and so are most low ones. The rest are
GAPS.md G30. Besides the fixes: `just check` runs `pnpm audit` and `uv audit` (skipped offline); the
Origin must be one of myllama's ports; sign-in links carry one-time codes; `web_fetch` asks before an
address the chat didn't name; API calls to this Mac or the local network ask, with **Always for this
API**; and rule commands and stdio MCP servers can run in the skill sandbox (`sandbox: true`, off by
default), which now also hides keys and sign-ins; a skill's rule commands always run there. The
findings are in SEC.md, "The M28 review".

### M29 Live provider check

Needs API keys, which the user enters in Settings. Runs the recorded-format tests' scenarios against
the live APIs and a signed-in Vibe, fixes what differs, and compares a day's totals with each
provider's dashboard (M6's "done when", never checked). Claude chats send the previous turns'
thinking blocks back with their signatures while the model stays the same; a switch to another model
falls back to text, as now.

### M30 Privacy coverage

- **Images:** text found by OCR in the Python worker is checked by the same detection, and matching
  regions are blacked out before an image leaves the machine.
- **Patterns:** street addresses and birth dates, per language.
- **Agent reads:** in agent mode the subscription's own file tools are turned off and myllama's file
  tools, which go through masking, are offered instead (Claude Code allows this; for Codex and Vibe
  the gap stays and is shown).

M30 is built: images are blacked out where text would be masked (or held back when they can't be
read), street addresses and birth dates are masked by pattern, and in a masking agent chat Claude
Code and Vibe read through myllama's masked file tools (Vibe's own tools can be turned off after all;
only Codex's gap stays, and is shown). As built in [design/11-data-masking.md](design/11-data-masking.md).

### M31 Retrieval quality

A local reranker (a cross-encoder in the worker) over the fused hits; folder scopes in the composer;
the "indexed" mode for project documents; long attachments indexed like library files for the chat
they belong to; audio attachments transcribed by whisper. A 30-question eval over a test library
measures each change.

M31 is built: a cross-encoder reranks the best 30 fused passages, reading each in windows
(mmarco-mMiniLMv2 by default; on the eval the right passage in the top five went from 77% to 87%, at 1
from 43% to 63%); a chat or project can search only some library folders; project documents can be
"indexed"; long attachments are indexed for their chat; sound files you attach are transcribed with
the dictation Whisper. As built in [design/05-library.md](design/05-library.md) and
[research/rageval.md](research/rageval.md). Not in it: vectors for agent memory and embedding
similarity for knowledge-graph merges, which ROAD had put here; they wait for a milestone of their own.

### M32 MCP and skills complete

MCP resources and prompts in the composer, sampling routed to the chat's model with approval, and
OAuth sign-in for HTTP servers. Skills: switches per project, `@skill` in the composer. Skill scripts
run only once GAPS.md G13 (code that runs on this machine) is answered, through the agent's terminal
and its guardrails.

M32 is built: MCP resources (`@`) and prompts (`/`) in the composer, sampling answered by the chat's
model with your approval, OAuth sign-in for HTTP servers; skills switched per project and named with
`@skill`; and G13 answered: a skill's scripts run in agent mode under macOS's sandbox (no network,
writes only in the chat's folder), asking first. As built in [design/10-tools.md](design/10-tools.md)
and [design/03-context.md](design/03-context.md).

### M33 Everyday polish

Titles written by a small local model after the first answer; more than one chat streaming at a
time; ⌘K commands on an editor selection; pasted images become attachments; a YAML mode with schema
checks for the config files; `canvas.auto: ask`. A proposed prompt: after an answer, a small model writes the likely next prompt and the empty composer shows it in gray, already typed; Tab fills it in to edit, Enter sends it as is, typing anything overrides it.

M33 is built: answers run on the server and outlive the page (switching chats, reloading or closing
the tab only stops following; Stop ends them), so two chats stream at once; a small local helper
model writes titles and the proposed next prompt; ⌘K rewrites a selection in the canvas; config files
get a YAML mode whose save names the line of each problem; `canvas.auto: ask` offers a new document in
the answer; pasted screenshots become attachments. As built in [design/02-chat.md](design/02-chat.md)
and [design/12-documents.md](design/12-documents.md). Not in it: ⌘K's preset commands and inline
diff, and ⌘K outside the canvas.

### M34 Extensions as packages

The first of two steps (GAPS.md G17). Step 1, this milestone, covers first-party extensions only:

- **Extension API** (`@myllama/extension-api`): a narrow, versioned surface instead of the whole
  `Kernel`: hooks, tools, services, routes under `/api/ext/<id>`, the extension's own settings slice
  and migrations, events. The tool contract moves here from `tools`, separate from the built-in
  tools (the coupling the v0.5.1 metrics pointed at).
- **UI slots:** a Settings tab, a composer button, a message action, a pane, a page and a canvas
  document type. An extension's frontend part is loaded with a dynamic import and shares React with
  the app.
- **Manifest:** a `myllama` field in the package's `package.json` (id, title, API version,
  permissions). The loader finds enabled extensions at startup; Settings → Features turns them on
  and off.
- **Moved out:** voice, annotations and notes, memory, research, API tools and stars. Masking stays
  first-party and on by default (a privacy guarantee); chat, providers, context, the store,
  projects and the tool runtime stay in the core.

M19, M25 and M26 are then built as extensions, which tests the API on a canvas type with its own UI,
on services with UI, and on routes alone.

Step 2, extensions installed by the user while myllama runs, waits for M28: code loaded into the
server runs with the user's rights, so it needs the manifest's permissions enforced and probably its
own process. MCP, OpenAPI tools and skills stay the way in for outside code until then.

*As built (2026-11-29).*

- **Packages:**
  - The six features are packages in `extensions/` (`apis`, `memory`, `notes`, `research`, `stars`,
    `voice`), each with `server/index.ts`, `web/index.tsx`, its tests and a manifest.
  - ARCH.md §2.1 describes the API.
- **Server:**
  - `kernel/extensions.ts` finds them, builds each one's `ExtensionContext` (narrow views of the
    kernel: the store as a `Pick` of the methods extensions use, the worker, models, search,
    budgets, masking, documents) and wraps it as a feature that starts after the core ones.
  - Routes moved under `/api/ext/<id>` (`/api/voice` → `/api/ext/voice`, `/api/starred` →
    `/api/ext/stars`, `/api/annotations` → `/api/ext/notes/annotations`…).
  - The chat reaches deep research through the `research` contract the extension provides
    (`ctx.provide`); with it off, a research turn says so.
- **Turning off** (Settings → Services or `features.disabled`):
  - Now works while myllama runs: the hook bus and the tool registry skip a turned-off feature's
    hooks and tools, and its extension routes answer 404.
  - Turning one on that didn't start needs a restart, which Services says.
- **Browser:**
  - `@myllama/ui` holds what the app and extensions share (icons, the settings kit, requests, live
    events, navigation); the app's file editor reaches extensions through `@myllama/ui/host`.
  - The app imports the browser parts of the running extensions before it renders (each is its own
    chunk in the build).
  - Settings, the router, the sidebar, project settings, the composer, the chat header and messages
    render the slots.
  - The chat streams that resume or follow a research run became a generic `follow(url)`; the
    research switch, its Stop and following a run after a reload moved into the extension.
- **Deviations:**
  - The tool contract stayed in `tools` (the plan moved it into the API, which re-exports its types
    instead).
  - Extensions get the database (`ctx.db`) but no migrations of their own yet, and the tables the
    six used (annotations, stars, research jobs) stay in the core's migrations, since existing
    databases have them.
  - The composer's Tools menu still lists API operations, asking the apis extension only while it's
    on.
  - `stars` and `research` became optional.
- **Tested:**
  - **Verified** on the test instance: all six load and run (tools, hooks, services listed);
    starring, the Starred page, a highlight painted after its live event, the Notes page and both
    Markdown exports, `/remember`, Settings → Memory, Voice and APIs, a project's memory section,
    and a deep research run started from the composer and stopped with Stop (the job stopped on the
    server).
  - With Stars turned off its endpoint answered 404 at once and, after a reload, the star button and
    the Starred link were gone; turned on again, it came back without a restart.
  - The tests moved with their code (imports changed, not what they check; the memory test's context
    part went to `context.test.ts`).
  - 311 pass, including a loader test (manifests, a broken package, routes, turning off and on) and
    a check that no extension imports `apps/`.

### M35 Subscription providers as extensions

Prepares myllama for publishing under MIT or Apache-2.0 (docs/research/open-source-licensing.md).
Using a Claude, ChatGPT or Mistral plan through a local agent is governed by each provider's terms,
which changed several times in 2026; the core shouldn't carry that decision for its users.

- **Provider slot in the extension API:**
  - An extension can register a `Provider` (the interface in `core`), its settings fields and its
    model overrides.
  - The registry in `apps/backend/src/providers.ts` stops hard-coding the subscription types.
- **Three provider extensions:** `claude-code`, `codex` and `vibe`, with their SDK dependencies in
  their own `package.json`. They are not installed with the core: `just extension add <name>` (or
  copying the package into `~/.myllama/extensions/`) adds one.
- **Consent:** the manifest names the provider, a link to its terms and what the extension needs (a
  local CLI login, spawning a process). Enabling it the first time shows this and asks the user to
  accept it at their own risk; the acceptance is stored with the settings and shown in Settings →
  Providers.
- **Claude Code through the CLI:** the extension runs the user's installed `claude` binary instead of
  `@anthropic-ai/claude-agent-sdk`, the route other tools (Cline) use. Whatever the SDK gave that
  the CLI's stream output doesn't (hooks for tool approval, account info) is listed, and either
  rebuilt on the CLI or dropped with a note.
- **Where they live:** first in `extensions/` of this repository; whether they move to their own
  repositories is decided when the core is published (GAPS.md).

Depends on M34's extension API. User-installed extensions in general wait for M28, but these three
are first-party code the user chooses to add, so they run like the M34 extensions.


*As built (2026-11-29).*

- **Packages:** `extensions/subscriptions/{claude-code,codex,vibe}`.
  - Each is a package with its SDK dependency, a `risk` field in its manifest and a server part that
    registers a provider type (`ProviderType` in `@myllama/extension-api/server`).
  - The loader reads `extensions/` and `~/.myllama/extensions/`; `just extension add|remove <name>`
    links one into the latter and prints its terms.
- **Registry:**
  - The registry builds an added type only after `termsAccepted` is set (Settings → Providers,
    "Accept and use at my own risk", `PUT /api/providers/:id/terms`).
  - Without the extension the provider is listed as "not added".
  - `@myllama/providers` no longer depends on either SDK; the host-tools MCP server, transcripts and
    timing stay there for the extensions to share.
- **Deviations:**
  - Claude Code still runs through `@anthropic-ai/claude-agent-sdk`, now pointed at the user's
    installed `claude` when one is on the PATH; replacing the SDK with the CLI's own stream protocol
    needs the host tools over HTTP MCP and approvals through `--permission-prompt-tool`, and is left
    for later.
  - The subscription type names stay known to the core (agent mode, billing, labels key on them).
- **Tested:**
  - **Verified** on a test instance: not added → "not added" with the command; added → the risk box;
    accepted → connected; a chat with Haiku 5.5 through Claude Code answered.
  - 314 tests pass, 3 new for the registry.

### M36 Images

Moved out of M25 on 2026-11-29: Ollama (0.40.17-rc3 here) refuses image models over its API, and
documents image generation only for its command line. When it serves them (`x/flux2-klein`,
`x/z-image-turbo`), an `images` extension adds a tool and a composer mode for text-to-image and, once
Ollama supports it, image-to-image; results show in the answer (tool results carry files since M25)
and open in the canvas as an image document with versions. Another local engine (diffusers in the
Python worker) stays the fallback if Ollama doesn't.

### M37–M41 Agent memory

An extension, `agent-memory`, on top of memory.md. The plan and its reasons are in
[research/agent-memory.md](research/agent-memory.md). M37 is built (PR #3). Vectors and hybrid
recall for memory are part of M31.

M38 is built: `apps/memeval` (`just memeval`) runs LongMemEval questions through the API with memory,
with the history in context and without it, and reports accuracy and calibration. The first run is
in [research/memeval.md](research/memeval.md): qwen3.8:27b gets 93% with the history in context and
30% with memory, because the model saves facts in too few chats. That makes extraction by the system
(M39) and a date on every saved fact the next steps.

M39 is built (PR #17): after each answer a second pass suggests memories from the user's words, checked
against memory.md and agent memory (updates, contradictions, what is out of date), held in an inbox
until you keep them. As built in [research/agent-memory.md](research/agent-memory.md). With every
suggestion kept, the same questions score 57% with memory instead of 30%
([research/memeval.md](research/memeval.md)); temporal reasoning (40%) is what's left, mostly
because a replayed turn without its session date gets the day of the run.


M40 is built: a chat that is compacted, or has gone quiet for three hours, gets an episode (what was
asked, found, decided and left open). A new chat in a project starts with "Last time in this
project", and reflection suggests the project's decisions and lessons in the inbox, each citing its
episodes. As built in [research/agent-memory.md](research/agent-memory.md).

M41 is built: unused facts fade into an archive (each use slows it; profile facts and preferences
stay), forgetting takes along what rests only on the forgotten memory, and deleting a chat removes
for good what only it supported, in memory and in the knowledge graph. The store exports as JSON and
JSON-LD. As built in [research/agent-memory.md](research/agent-memory.md).

### M47 Memory eval fixes

What the M38 and M39 runs left ([research/memeval.md](research/memeval.md)):

- **A date on every turn.** 298 of 344 facts saved in the M39 run carry the day of the run, because
  memeval gives the session date only in a session's first message. memeval dates every turn, and
  extraction uses a date the conversation states over today's. Then M38 is rerun to show what the
  dates cost.
- **Answers that repeat themselves** (M38's failure 4, still 13 of 30 answers): a cap on output and a
  check for a repeating tail in the tool loop; stray `</think>` text is stripped.
- **Confidence apart from abstention** (M38's failure 5): the prompt asks how sure the model is that its
  answer is right, so an honest abstention isn't scored as a confident miss.

---

### M42–M44 The knowledge graph in chats, and its wiki

Until M42 the graph reached a chat only through `graph_search` and `graph_neighbors`, which a model
had to call itself; models without tools never saw it, and library search didn't know that "RRF" and
"Reciprocal Rank Fusion" are one thing.

*As built (M42, 2026-12-01).* In the `knowledge-graph` extension, on two kernel hooks:
- `context` (with the chat's Library switch on; `ContextScope.library` is new): the runs of up to five
  words in the message are looked up by name and alias, longest first; the entities found (names of
  several words first, then the most mentioned, at most eight) become a **Knowledge graph** part
  placed with the sources: type, other names, description, up to four relations and where it was
  found, within 800 tokens. It shows in the meter and is masked with the rest of the request. Its
  places are cited `[[g1]]`… and become numbered sources after the ones the turn searched first
  (`numberGraph`), so answers cite them as chips; the answer's details list the entities
  (`ReplyParams.graph`).
- `expand_query` (new): the library's search asks every feature for other names of what the query
  names; they go into the keyword search as phrases and next to the query for the meaning search.
- Not built: neighbours as search terms (only names of the same thing, to keep searches precise).
  The rest that's left is in RELEASE.md under technical debt.

*As built (M43, 2026-12-01).* In the `knowledge-graph` extension, on top of M39:
- Names in answers: `POST /marks` returns the entities each answer names (at most 12); the message
  slot passes them to the Markdown renderer as marks, which underlines each name where it first
  appears (outside code, links and math), shows a card on hover (type, description, places,
  relations) and on a click opens the graph around it in the canvas.
- One extraction from conversations: a memory suggestion you accept (M39) goes into the chat's
  graph as things and relations through `fromChat`, cited to the chat; no second extractor reads
  the chat. Attached documents and the canvas documents an answer writes go to the graph's own
  extraction (M15) as sources of their own, once the graph has entities.
- Chat sources (chat, attachment, document) get negative ids in `kg_sources`, so places, citations
  and exports treat them like library files and link to the chat or the document.
- A chat reads and feeds its project's graph, else the default one.
- docs/design/07-knowledge-graph.md has the details.

*As built (M44, 2026-12-01).* The wiki, in the `knowledge-graph` extension:
- A page for each entity found in at least two sources (at most 25 per graph); **Make a wiki page**
  adds any other, and a page can be removed (its versions are kept).
- Pages are canvas documents, so versions, the diff and editing come from the canvas.
- After every extraction (library files, chat documents, accepted memories) the pages of what it
  mentions are updated in the background with the graph's model; **Update the pages** does it now.
- An update only adds paragraphs, every sentence with footnotes to its sources (quote and link);
  no line of a page is changed, so the user's edits survive by construction.
- On the Knowledge graph page and as a project's **Wiki** view.
- Tested on a test instance with llama3.1:8b: 7 pages from two documents and a chat; after a hand
  edit, a new attached file about one entity added three cited paragraphs as version 3, and the
  hand-written section was still there.
- Not built: a lint for contradicting or outdated paragraphs (the methods survey's suggestion),
  pages in the chat context, links between pages.

### M45 Personal assistant

The direction the milestones before it serve: an assistant for one person that keeps close control of
their data and can explain itself.
- **Privacy under control:** what leaves the machine is decided by the user's rules and shown per
  answer (masking, local models first, M30's coverage), not left to the model.
- **Explains itself:** each answer can say what it used (entities, relations, documents, memory),
  what it inferred, and what it left out and why.
- **Strict answers from a domain graph:** for a domain with an ontology (M16), answers come from the
  knowledge graph and its sources, and a question the graph can't support is answered as such instead
  of guessed.
- **Integrations as extensions:** mail, calendar, notes or a domain system are added as extensions
  (M34) with their own data access and privacy rules, not built into the core.

M45 is built: an assistant is a project in assistant mode, with its own section in the sidebar (there
can be several). Its chats answer only from the user's facts (the project's knowledge graph with its
sources' quotes, memory, and the projects it reads: projects can now read others' memory and graphs,
read-only, as a hierarchy), cite each one, and decline what the facts don't answer. A report under
each answer gives the statements the facts back, the ones nothing backs, what was used and what left
the Mac. Local models only unless the project allows online ones, always masked. The first
integration is a calendar extension (.ics files or URLs) whose events stay on the Mac by default,
built on the extension API alone. As built in [design/03-context.md](design/03-context.md).
Departures: the strictness is by citation, not by the ontology (a graph's ontology steers what is
extracted, not what an answer may say); the extension point the calendar uses (`facts` in the context
hook) was added to the core in this milestone.

### M46 API integrations learned once

Today a service reaches a chat through an OpenAPI spec added by hand (the `apis` extension) or an MCP
server. M46 lets the model integrate a service ad hoc, and keeps what it learned:
- **The first time:** the model finds the service's API documentation (web search, a spec URL, the
  docs site), works out the calls the task needs, writes the integration (requests, auth, parameters,
  how to read the answers) and tests it against the live API. Calls that read run on their own; calls
  that write, delete or cost money ask first (M22's guardrails and tool policies), and keys go to the
  secrets store, never into the profile.
- **The profile:** what worked is kept in structured memory (M37) as an entity of type `api` with its
  base URL, auth method (a secret reference), operations with parameters and an example, limits, the
  date it was tested and the docs it came from. M39's inbox confirms it like any other memory.
- **Later chats:** a message that names the service recalls the profile, and its operations are
  offered as tools (as `apis` does with a spec), so the docs aren't read again. A call that fails
  against a stored profile (the API changed) marks it stale and starts the research again for that
  operation; the new version supersedes the old one, which stays in the history.
- **Not in scope:** sharing profiles between users, and services that need a browser login.

M46 is built: with web search on, the model reads a service's docs, defines the calls it needs
(`define_api`), tries them (`api_call`: reads run, writes ask) and keeps what worked (`save_api`) as a
small OpenAPI spec that the API tools run, so no code is written or run. A key is asked for in the
chat and goes to the Keychain without the model seeing it. The profile waits in the memory inbox as an
`api` thing; once accepted, a chat that names the service gets its operations. A call that fails as if
the API changed marks it stale and tells the model to learn it again; the old version is kept. Tested
live with Open-Meteo and a local service with a key and a write. As built in
[design/10-tools.md](design/10-tools.md). Not in it: M22's cost guardrails for paid calls (writes ask,
but a GET that costs money runs like any read), paging, file uploads and sign-in flows.

## 5. Order (2026-11-29)

The milestones in four phases. Each is released as its own version when it is done; a phase is one
line of versions, started by its first milestone's `.0`. M34 opens v0.6: it adds the extension API (a
contract extensions are written against), moves the endpoints of six features under `/api/ext/` and
lets features be turned off while myllama runs, which is more than the restructuring of v0.5 (v0.5.2
is the documents and code analysis since v0.5.1).

| Phase | Milestones | Versions |
|---|---|---|
| 1 | M34 extensions as packages ✓, M35 subscription providers as extensions ✓, M14 clarifying questions ✓, M19 notebook canvas ✓ (v1), M25 more multimodal ✓ (without images, see M36), M26 OpenAI-compatible endpoint ✓ | v0.6.0–v0.6.5 |
| 2 | M37 agent memory ✓, M38 memory evaluation ✓, M15 semantic extraction ✓, M42 the graph in chats ✓, with M39 memory extraction ✓ and M43 entities in answers ✓, then M16 ontologies ✓, M17 the research workspace ✓, M44 the wiki ✓, M47 memory eval fixes ✓, M40 episodes ✓ and M41 forgetting ✓, with M27 the deal-room template ✓ as their test case | v0.7.0–v0.7.13 |
| 3 | M30 privacy coverage ✓, M31 retrieval quality ✓, M32 MCP and skills ✓, M33 everyday polish ✓, M36 images once Ollama serves them, M46 API integrations ✓, then M45 the personal assistant ✓ | v0.8.0–v0.8.6 |
| 4 | M28 security review, M29 live provider check | v0.9.0–v0.9.1 |

M34 comes first so that M19, M25 and M26 are built as extensions. M35 follows it because it is the step that lets the core be published under a permissive license. M16 is in phase 2 because M27
uses its ontology. M26 opens the API to other apps before the security review in phase 4, so it
brings its own keys per client and the launch token from M28 with it. M45 closes phase 3 because it
needs M30's privacy coverage and phase 2's graph and research work. M37 opens phase 2 because its
store serves M15–M17, and M38 follows at once so the later memory work is measured.

## 6. Research questions and where they are worked on (2026-11-29)

The questions are stated in [IDEA.md](IDEA.md#2-the-research). The milestones that serve each one:

| Question | Milestones |
|---|---|
| Q1 reliability and predictability of SLMs | M38, M37, M39–M41, M21, M31 |
| Q2 memory and context structures | M37, M39–M41, M21 |
| Q3 relation structures from documents | M15, M16, M23, M27 |
