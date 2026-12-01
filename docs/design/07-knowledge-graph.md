# 7. Knowledge graph from the library (M15)

Part of the [design](../DESIGN.md).

**Why:** Text search finds passages; a graph of entities and relations lets answers follow connections and name where each fact came from.


The `knowledge-graph` extension (`extensions/knowledge-graph`) builds a graph of entities and
relations from library files and ties each to where it was found.

- **Store:** its own tables (M34): `kg_entities` (label, a normalized key, type, description),
  `kg_aliases`, `kg_relations` (source, predicate, target, confidence; one row per triple),
  `kg_mentions` (entity or relation → library file, character range in the file's extracted text,
  page, quote), `kg_files` (how far extraction got in each file, by content hash), `kg_schemas`
  (classes and predicates), `kg_merges` (suggested merges and what was decided) and `kg_fts` (FTS5
  over labels, aliases and descriptions, a label counting most).
- **Extraction** (`server/extract.ts`, `server/job.ts`): a file's cached text (Markdown with page
  markers, §5) in pieces of about 6,000 characters cut at paragraph breaks; one call per piece to a
  model (temperature 0, effort off) that returns JSON entities (name, type, description, aliases) and
  relations (source, predicate, target, a verbatim quote). **Grounding:** an entity is kept only where
  its name or an alias occurs in the piece as a whole word, and each occurrence becomes a mention with
  its page; a relation needs both ends found, and counts as sure (1) when its quote is in the text,
  half (0.5) when it isn't. With a schema, other types and predicates are dropped; without one, a
  starter set (GAPS.md G10) that the model may extend.
- **Runs:** one at a time in the background, with progress (`graph_changed` events), Stop, a time
  budget (120 minutes by default) and, for online models, the budgets of §3 and masking (§11). A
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
  next to the query for the meaning search). ROAD.md M42. A project chat's part comes from its
  project's graph (the research basis), others from the default one (M43).
- **Entities in answers** (M43): `POST /marks {projectId, texts}` returns, per answer, the entities
  it names (`marksIn`: `namedIn` over up to 20,000 characters, at most 12) with type, description,
  names to look for, up to three places and five relations. The extension's `useChat` asks once per
  chat after an answer is written, and its message slot returns them as marks. The Markdown renderer
  (`packages/markdown/src/marks.tsx`) assigns each mark to the first block whose source names it; a
  rehype step wraps the first whole-word match outside code, links and math in a `#mark-n` link
  that renders as a dotted underline with the card on hover. A click makes a `graph` document around
  the entity (`POST /documents` with `around` and the chat) and opens it beside the chat.
- **Sources besides library files** (M43, `server/sources.ts`): `kg_sources` (in myllama's
  database, shared by all graphs) gives a chat, an attachment or a canvas document a negative id.
  Mentions keep it as their file id, so places, citations and outputs work unchanged:
  `sourceUrl` links library files as before and other sources to the chat (`/c/<id>?node=…`) or
  the document (`/d/<id>`); the file namer uses their titles. `pendingUpdates` skips them.
- **Fed from chats** (M43, `server/feed.ts`), into the chat's graph (its project's, never a
  snapshot; else the default one):
  - `fromChat`, a `knowledgeGraph` contract method: agent-memory calls it when a suggestion is
    accepted (M39). An item's `about` names become entities; a relation suggestion becomes a
    relation; a value's entity an entity. Each gets one mention citing the chat, its quote the
    fact (a hash of it is the position, so the same fact twice is one mention). No second
    extractor reads the chat.
  - `after_answer`: the documents attached to the message and the canvas documents (markdown, html,
    csv) whose newest version the answer wrote go to the graph's own extraction (`RunRequest.texts`)
    as sources of their own. Only for a graph that has entities already, texts of 200 characters or
    more, and a text not read before as it is (its hash is kept on the source). They queue until no
    extraction runs.
- **The wiki** (M44, `server/wiki.ts`, `wikiText.ts`, `wikiRoutes.ts`): a page per important entity
  of a graph, kept as a canvas document (markdown, no chat), so versions, the diff and editing come
  from the canvas. `kg_wiki` (myllama's database) maps graph and entity to the document, says whether
  you added or removed the page, and lists the excerpts the page has read (source and a hash of the
  quote, so re-extraction doesn't count a quote twice).
  - Which pages: `important()`, the entities mentioned in at least two sources, most mentioned
    first, at most 25; plus the ones you add, less the ones you remove. A merge moves the folded
    entity's page to the kept one when that has none.
  - What a page reads: the entity's mentions and its relations', windows on one passage of a source
    counted once (word triples, half shared), cut to whole sentences, at most 12 per update.
  - Writing: one prompt per page (the entity, its relations, the page so far, numbered excerpts)
    asks for JSON paragraphs with a section and `[n]` markers. Paragraphs without a valid marker
    are dropped. `addToPage` inserts them under their section (or a new one at the end, or the
    opening) and turns markers into footnotes numbered after the page's own, with the source's
    link and quote at the end; no existing line is changed, so your edits stay. Each update is a
    model version with a note ("wiki: 2 paragraphs from 1 source").
  - When: `ExtractionRuns` reports the end of a run, `fromChat` its graph; the wiki queues the
    graph and updates it once no extraction runs, with the graph's model (else the default local
    one). `POST /wiki/update` does it now.
  - Shown on the Knowledge graph page (that graph's wiki), as a project's **Wiki** view (its graph,
    else the default), and as **Make a wiki page** on an entity. Footnotes render as GFM footnotes
    (the Markdown renderer keeps `#` links in the page).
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

*Not built:* reading a chat's conversation itself (only confirmed facts, attachments and canvas
documents, M43); M13's detector finding spans first (the model names them, and grounding checks
them); embedding similarity in entity resolution (with M31's vectors); ontology datatype properties
and reasoning beyond the hierarchy (domain and range, equivalent classes, restrictions); a lint for
the wiki (contradicting or outdated paragraphs, pages nothing links to).
