# Advanced context management: the `agent-memory` extension (plan, rev. 2)

In the roadmap the parts below are milestones M37–M41, with vectors folded into M31 (ROAD.md).

Sources (full references in literature.md; how memory should behave, from both papers: memory-model.md):
- **P1:** Du, *Memory for Autonomous LLM Agents: Mechanisms, Evaluation, and Emerging Frontiers*,
  arXiv:2603.07670, §3 "A Unified Taxonomy of Agent Memory".
- **P2:** Alake et al., *Oracle Agent Memory as an Enterprise Memory Substrate for Long-Horizon AI
  Agents*, arXiv:2607.13157.

The approach has three layers:
1. P1 §3's taxonomy is the backbone, because it names the axes the design has to cover.
2. P2's substrate (scoped records, raw evidence, a context card) supplies the record and API model.
3. A **memory graph** adds what neither paper builds: concepts and their connections, and structured
   data that can be queried.

## 1. P1 §3: three axes, and what myllama covers on each

P1 §3 describes memory along three independent dimensions. Each one becomes a column in the
extension's data model or a part of its code.

| Axis (P1 §3) | Value | In myllama today | In `agent-memory` |
|---|---|---|---|
| **3.1 Temporal scope** | working | the context window, compaction (§6.5), kept rules (M21) | the memory card is the managed part of working memory |
| | episodic | chat nodes, scratch (v22), searchable only inside a chat | `episode` records: chat summaries and turns, timestamped, linked to their nodes |
| | semantic | memory.md lines | `fact`, `preference` and `profile` items, plus the graph |
| | procedural | skills (§6.4) | `lesson` and `procedure` items that point to skills (later) |
| **3.2 Substrate** | context text | everything goes into the context | core memory.md, and the card |
| | vector | none (M21 gap) | `amem_vec`, optional (M31) |
| | structured (SQL, key-value, KG) | none | **the memory graph: entities, relations, attributes** |
| | executable | skills | skills stay where they are; this extension only links to them |
| | hybrid | none | FTS, graph walk and vectors, fused |
| **3.3 Control policy** | heuristic | auto-compact at 80% | budgeted card, decay sweep, TTL on probation |
| | prompted | `remember` | `memorize`, `recall`, `relate`, `query_memory`, `forget` |
| | learned | none | out of scope; the operation log keeps the data that learning would need |

P1 §3.1 says the hard part is the **transition policy** between types, and that consolidation is
"rarely automatic". In this design, an episode becomes facts through extraction, facts become
lessons through reflection, and each step leaves a provenance link (§3).

## 2. P2: the record model and how it is used

From P2, the extension takes:
- **Scope as first-class columns:** `user`, `agent`, `project` and `chat`, on every record. A
  query can ask for an exact scope or widen to the scopes above it.
- **Raw messages as evidence:** chat nodes are never rewritten. Every derived record links back to
  node IDs, so it can be checked, re-extracted or dropped together with its chat.
- **An active core and a passive store:** the store is plain SQL that works without an LLM
  (explicit writes and FTS recall). LLM work (extraction, summarizing, linking) is a separate layer
  that can be turned on or off.
- **A context card each turn:** a short summary, the profile, the top recalled items and the
  graph neighbourhood, under a token budget. P2 reports about 10× fewer tokens than flat history.
- **Actor profiles:** the user (and later agents) as an entity in the graph, with attributes.
  Today the user is the unstructured "About the user" block.
- **Deleting a chat** removes chat-scoped records. User-scoped and project-scoped records survive
  unless their only evidence is gone (M41).

P2 leaves dedup, revision, staleness and forgetting as future work. P1 §7 and the plan's milestones
M39 and M41 cover them.

## 3. Structured representation: the memory graph

Text items alone can't answer "what's connected to X", "what did we decide about the Berlin
office, and why", or "which suppliers have a contract ending this year". Three sources point the same way:
- P1 §3.2 lists knowledge graphs and SQL as structured substrates.
- P1 §4.2 cites RET-LLM, which writes triplets at write time.
- P1 §9.2 proposes "causal parent" links walked at retrieval.

### Data model (own tables via `ctx.db`, prefix `amem_`)

```
amem_entity(id, scope, project_id, conversation_id, type, name, canonical, summary,
            created_at, updated_at, status)              -- person, org, project, place, doc, concept, task…
amem_alias(entity_id, alias)                             -- "Gregor", "the user", "G." → one entity
amem_item(id, scope, project_id, conversation_id,
          kind: fact|preference|profile|episode|lesson|procedure|decision,
          text, status: probation|active|superseded|archived,
          confidence, importance, last_access, uses, created_at, valid_from, valid_to,
          superseded_by, source: user_said|model_inferred|reflection|imported)
amem_edge(id, src, rel, dst, scope, confidence, valid_from, valid_to, source, created_at)
          -- src/dst are entity or item ids ("e:…", "i:…"): Gregor —works_on→ myllama,
          -- decision —because→ fact, item —about→ entity, episode —caused→ decision (P1 §9.2)
amem_attr(entity_id, key, value, type: text|number|date|money|ref, valid_from, valid_to, source)
          -- structured data: contract.end_date = 2026-12-31, budget = 2000 EUR
amem_evidence(record_id, conversation_id, node_id, quote)    -- provenance for every record
amem_fts (FTS5 over item text, entity names and aliases)
amem_vec (record_id, model, vector)                          -- M31
amem_log (at, op, record_id, conversation_id, detail)        -- every read, write and change
```

Design rules:
- **Edges and attributes are time-versioned** (`valid_from` and `valid_to`). A change supersedes
  the old edge or attribute instead of overwriting it, so "where did they work in 2025" can still be
  answered. This covers the conflict handling that P1 §7.3 describes and P2 lacks.
- **Relation names are free text, normalized** (lower snake_case), with a small seed vocabulary:
  `is_a`, `part_of`, `works_on`, `owns`, `prefers`, `decided`, `because`, `about`, `depends_on`,
  `contradicts`, `same_as`. Projects can add their own. If a project defines an OWL or SKOS schema,
  it could map to these later.
- **Items stay the unit of meaning, and entities are the index.** Every fact is a sentence a model
  can read, linked `about` the entities it mentions. Retrieval can go text-first or graph-first and
  still return readable text.
- **Rendering for the context:** the card shows a compact outline, not raw triplets. For example:
  `myllama (project) — owner: the user; depends_on: Ollama; decided 2026-11: extensions as packages
  (because: core stays small)`. A small model can read this, and it costs far fewer tokens than
  JSON-LD.

### Reading the graph

- **Seed and expand:** match entities named in the user message (by alias or FTS), then walk 1–2
  hops (P1 §9.2 traversal). Rank by `relevance × recency × importance × edge confidence` and cut to
  the budget.
- **`query_memory`:** a constrained structured query, not free SQL. Example:
  `{entity?, type?, rel?, attr?, op?, value?, as_of?}`, as in "entities of type contract with
  end_date < 2027-01-01". This covers the ChatDB case (P1 §3.4) without giving the model the
  database.
- **`recall`:** text search over items, with filters for scope, kind and time.

## 4. Milestones (revised)

**M37. Store, graph and prompted control** (~1.5 weeks)

*As built (2026-11-29, branch feat/agent-memory).*
- **Where it lives:** `extensions/agent-memory`.
- **Backend seam:** `server/backend.ts` defines `MemoryBackend`.
  - Required: `memorize`, `recall`, `card` and `forget`.
  - Optional (graph): `relate`, `setAttr` and `query`.
  - Optional (page): `overview` and `evidenceOf`.
  - The tools, the card and the routes use only this interface. A library (Mem0, Graphiti/Zep,
    Oracle, FalkorDB) plugs in through `createBackend`, and graph tools are offered only when its
    backend has them.
- **The SQLite backend** (`server/store.ts`):
  - Tables: `amem_entity`, `amem_alias`, `amem_item`, `amem_edge`, `amem_attr`, `amem_evidence`,
    `amem_log` and `amem_fts`.
  - Scopes are user, project and chat. A write that asks for a scope the chat doesn't have lands in
    the user scope.
  - Relations (with `single`) and attributes are versioned. `as_of` works for `query_memory` and for
    `recall`; superseded items stay searchable for `as_of`.
  - Attribute values are typed (date, money, number, text) and compared by number.
  - The card ranks by bm25 relevance × recency (30-day half-life) × importance. Entities named in the
    message (alias match) come first, then entities found by search, then loose facts.
- **Core changes:**
  - `ContextScope.query` and `.preview`: the meter's preview counts no reads.
  - `ContextContribution.recalled`, placed after the sources block, so the stable prefix still caches.
  - `promptParts(…, {query, preview})` in `chat/reply.ts` and `context.view`.
- **Not yet:**
  - A `memory` contract via `ctx.provide`, for research and sub-chats.
  - A settings switch for the card budget (fixed at 1,500 tokens).
  - Evidence node ids: tool calls don't know their node.
- Tables above (without vectors). Explicit writes through tools:
  - `memorize {text, kind, about[], scope, importance}`
  - `relate {src, rel, dst, valid_from?}`
  - `set_attr {entity, key, value}`
  - `forget {id}`
- Reads through tools: `recall` and `query_memory`.
- An entity resolver that matches aliases case-insensitively and creates an entity on first mention.
- The memory card in the context, budgeted (default 1.5k tokens), placed **after** the stable
  prefix so prompt caching survives. memory.md stays core, sent whole.
- Every operation goes to `amem_log`. A read-only page lists entities, items and edges with their
  evidence.
- Core changes:
  - `ContextScope` gets `query` (this turn's user text).
  - `ContextContribution` gets a `recalled` part, placed after the sources block.
  - Both `promptParts` callers (`chat/reply.ts`, `context.view`) pass the query.
- Acceptance:
  - With 500 items and 200 entities, the card stays under budget.
  - The context meter shows what was recalled.
  - "When does the Acme contract end?" is answered from `query_memory`.
  - A fact that changes keeps its history.

**M39. Write path: extraction and consolidation** (~1.5 weeks)
- An extractor runs in the background after each answer (`after_answer`), using a local model by
  default. From the turn it proposes items, entities, edges and attributes, each with an evidence
  quote.
- Candidates are canonicalized and resolved against existing entities.
- What the model inferred goes to probation. What the user stated becomes active.
- Contradictions are flagged with `contradicts` edges and sent to an inbox.
- Gate: the turn shows "3 suggested memories". By default nothing becomes active without approval,
  until extraction proves reliable.

*As built (2026-12-01, branch feat/m39-memory-extraction).*
- **Trigger:** `after_answer` queues the turn and returns at once. `Extractor` (`server/extract.ts`)
  works through the queue one turn at a time. It skips a turn when memory or suggestions are off, or
  when the user's message is under 12 characters.
- **Model:**
  - `memory.suggestModel` when set (it must be local);
  - else the chat's model when it is local;
  - else `pickDetectionModel`'s small local one.
  - It runs at temperature 0 with effort off. Online models are never used, so nothing is masked.
- **What it is set against:** the lines of memory.md and the project's memory.md (ids `md_…`, a hash
  of the line, through the `memoryFile` contract the `memory` extension provides), up to 12
  memories recall finds for the turn, and up to 12 items about the user (an old address shares no
  words with a new one, so recall alone misses it).
- **First call:**
  - The prompt holds the user's message, the answer (cut to 3,000 characters), the turn's date, and
    those memories, with their ids and dates.
  - The reply is JSON: `memories` (text, kind, about, said_by, quote, date, scope, existing,
    relation, importance), `values` (typed attributes) and `relations`.
  - `relation` sets each memory against the known ones:
    - `same` is dropped;
    - `updates` replaces the old memory when accepted;
    - `contradicts` waits for a choice;
    - `new` is everything else.
  - `existing` may list several ids: an accepted update then retires the others too (items
    superseded, memory.md lines taken out).
- **Second call: what is out of date.** A focused prompt lists the same memories and the user's
  message and asks which can't be true any more, with the memory that replaces each. Asked as part
  of the first prompt, qwen3.8 always returned an empty list; on its own it found both stale
  "lives in Freiburg" memories after "Zurich is treating me well". This catches the case where the
  chat model already saved the new fact with `remember` or `memorize` while answering, so the first
  call finds nothing new. Each one becomes a `retire` suggestion ("No longer true: …"); accepting
  it supersedes the item (or archives it when nothing replaces it) or takes the line out of
  memory.md. llama3.1:8b got this wrong in the probe (it flagged the newest memory), which is one
  reason suggestions wait for confirmation.
- **Checks** (`parseExtraction`):
  - A suggestion whose text matches a kept memory word for word is dropped.
  - A quote counts only if it is found in the user's message (after normalizing case, quotes and
    spaces). Only then is a suggestion `user_said`. A quote found only in the answer is kept as
    evidence but makes the suggestion `model_inferred`; a quote found nowhere is dropped.
  - An `existing` id the model wasn't shown makes the suggestion `new`.
  - Dates must be `YYYY-MM-DD`. Repeats in one reply are dropped.
  - At most 8 memories, 6 values and 6 relations per turn.
  - "user", "me", "I" become "the user" (`selfName`, in the store too, so the model's own tools and
    the extractor meet in one entity).
- **The inbox** (`server/proposals.ts`, table `amem_proposal`):
  - Suggestions are held there, not as `probation` items, because relations and values have no
    status.
  - `accept` applies a suggestion through the store: `memorize` with `replaces`, `relate`, or
    `setAttr`. The suggestion's date becomes `valid_from`; its quote and node become the evidence.
  - A contradiction can be resolved three ways: keep the new one (replace the old), keep both
    (linked `contradicts`), or keep the old one (`reject`).
  - `undo` forgets what a suggestion became, restores what it retired, and puts memory.md lines back.
  - An accepted update of a memory.md line rewrites the line in place (the new fact isn't also put
    in agent memory). When the line was edited meanwhile, the fact goes to agent memory instead.
- **Confirm:** `memory.confirm` decides what waits:
  - `all`, the default, holds everything;
  - `inferred` keeps `user_said` at once;
  - `none` keeps everything at once (the memory evaluation runs this way).
  - Contradictions always wait, and so does any change to a memory.md line: it is the user's file.
- **Dates in recall:** the card and `recall` show each item with the day it became true
  ("… (2026-11-17)"). This answers M38's failure 2.
- **UI:**
  - A chip in the answer's action row ("2 suggested", or "3 kept") opens that turn's suggestions.
  - The Memory graph page starts with the inbox: contradictions first, **Accept all**, recently
    decided with **Undo**, and the queue's state and last error.
- **Not built:**
  - Entities are not canonicalized beyond alias matching and "the user".
  - Values and relations are not set against existing ones: a new value closes the old one, as
    `set_attr` always does.

**M40. Episodes, context card and reflection** (~1 week)
- `before_compact` and a finished chat each produce an episode: a P2 thread summary linked to its
  nodes and its entities.
- The card gains a "last time in this project" line.
- Reflection turns episodes into lessons and decisions, each with `because` edges and cited episodes.

*As built (2026-12-02, branch feat/m40-episodes).* `server/episodes.ts`. Choices made at the start:
an idle chat counts as finished, every chat of two exchanges or more gets episodes, and reflection's
results go to the inbox.
- **Episodes:** an item of kind `episode`, in the project's scope inside a project and the user's
  outside. Its text reads "Chat “title” (date): …": two to four sentences on what the user wanted,
  what was found or done, what was decided, and what was left open. It is linked `about` its
  entities, with evidence on the chat's last message. `amem_episode` records which chat it covers,
  up to which message, and whether reflection has read it.
- **When:** `before_compact` queues the chat; a sweep every ten minutes queues chats quiet for 3
  hours (and changed within 7 days, so old history isn't summarized all at once), once per change.
  An episode covers the chat's own messages on its active branch since its last episode, and needs
  two exchanges ending in an answer. The transcript keeps the start and the end of a long chat
  (14,000 characters).
- **Model:** the one suggestions use (`llm.ts`, shared with the extractor): the one set, else the
  chat's when local, else a small local one. Episodes follow the Suggest memories switch.
- **The card:** in a project chat, `lastEpisode` (the newest episode of another chat in the project)
  comes first as "Last time in this project: …".
- **Reflection:** after a project's episode, up to six unread episodes and the project's kept
  decisions and lessons go to the model. It returns decisions and lessons, each citing episodes in
  `because`; uncited ones, unknown ids and repeats are dropped. They become suggestions with source
  `reflection` (they wait unless Confirm is *none*), quoting the episodes. Accepting one links it
  `because` to each.
- **Episodes stay as they are:** the extractor still sees them, so a fact that only repeats one is
  skipped. But the out-of-date check never gets them, and a suggestion set against one is made new
  (`sparingEpisodes`).
- **Extension API:** `ctx.chats` gains `listConversations` and `ancestors`.
- **Tested** on a test instance with llama3.1:8b:
  - A two-exchange chat about an offsite gave an episode naming the flight, the hotel and what was
    open.
  - A new chat in the project asked "Where are we staying, and how do we get there?" and answered
    with the hotel, the flight and the open airport transfer, without being told.
  - Compacting that chat wrote its own episode.
  - Reflection suggested two decisions, each citing its episode.
- **Not built:** episodes in the knowledge graph; reflection outside projects; lessons pointing to
  skills (procedures).

**M41. Forgetting and governance** (~4 days)
- Use reinforces items and time decays them. A sweep archives what has gone stale.
- `forget` and deleting a chat cascade along evidence.
- Export the store, and the graph as JSON-LD or Turtle.

*As built (M41, 2026-12-02)*, in `extensions/agent-memory/server/forgetting.ts`:
- **Decay.** An item's strength is `(0.2 + 0.8 · importance/10) · 2^(−days unused / half-life)`, with
  a half-life of 30 days doubled by each use (at most six doublings), as in spaced repetition. Uses
  are the card's items and what `query_memory` returns (`used`, also in `MemoryBackend`); recall's
  recency uses the same half-life. A sweep at start and once a day archives items below 0.1 (an
  unused item of importance 5 after ~78 days); profile and preference items never fade. Fading
  doesn't cascade: a lesson outlives the episodes it was drawn from.
- **Forget** archives (restorable) and cascades along `because`: an item whose every `because` link
  pointed to forgotten items is archived with it. Restore reopens the links the archive closed.
- **Deleting a chat** (a kernel hook, `conversation_deleted`, also run at start for chats deleted
  while the extension was off) removes for good:
  - the chat's evidence rows; a message a living branch still shows keeps its evidence, moved to
    the branch;
  - every item, relation and attribute left without evidence, the chat's own chat-scoped items,
    `about`/`because` links with a removed end, and entities nothing that stays refers to;
  - items drawn from episodes (`because`) only when all their episodes are gone;
  - the chat's suggestions (a reflection's stays while an episode it cites does), suggestions set
    against a removed record, the chat's episode rows and its log lines.
  An item a removed one had superseded is current again. A fact said in two chats has evidence from
  both (a repeated `memorize` now adds the second chat), so it survives either deletion. The
  knowledge graph drops the chat's source (`chat:<id>`) from every graph, with what only it
  mentioned.
- **Export:** `GET /export?format=json` (everything with evidence, archived and superseded included)
  and `format=jsonld` (current entities and items; relations and attributes as `m:` properties in
  `urn:myllama:memory:vocab#`; items with `schema:text`, `schema:about`, dates and
  `prov:wasDerivedFrom` their chats). It expands to RDF with the `jsonld` library.
- **Tested** on a test instance: a fact kept from one chat and a decision from another; deleting the
  first chat removed its fact, entity, relation, its two suggestions and its graph source and entity,
  and left the decision. The memory page lists the archive with Restore, and both exports download.
- **Not built:** import of an export; decay of entities and relations (they go with their items or
  their chat); memory.md lines taken out with their chat.

**Part of M31: Vectors and hybrid retrieval** (~4 days, optional)
- Embeddings via the py-worker.
- Results from FTS, graph expansion and vector search are fused with reciprocal rank fusion.

**M38. Observability and evaluation** (alongside every milestone)
- A memory trace next to M21's retrieval trace.
- `agent-memory.test.ts` regressions.
- A LongMemEval-style set with graph questions (multi-hop, "as of", attribute filters). P2 is
  weakest on multi-session reasoning and event ordering, so those categories get extra cases.

## 5. Open decisions

1. Should the graph live in SQLite tables (proposed: simple, local, transactional), or in a graph
   database? FalkorDB is in ../FalkorDB.
2. Should the relation vocabulary be free with a small seed list (proposed), or a fixed schema per
   project?
3. Should extraction (B) start in suggest-only mode (proposed)?
