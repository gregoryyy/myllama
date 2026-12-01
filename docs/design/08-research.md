# 8. Deep research

Part of the [design](../DESIGN.md).

**Why:** Some questions need many searches and a written, cited report, which one long completion can't do reliably.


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

**Claims** (`claimsOf`): an answered run's report split into its cited sentences, each with the
sources its `[n]` point to (from the report's Sources list) and the graph entities it names
(`knowledgeGraph.named`), computed once per report version. The tab indexes the claims by entity.
**Run branch** posts every question of a subtree without a finished run, with `researchClarify:
false`. `ResearchJobs` runs at most two jobs at once (`MAX_RUNNING`); a job started beyond that shows
as `queued` in its chat and the tree and runs when one ends, and stopping it while it waits leaves it
stopped and resumable.

**Project templates** (M27, the `templates` extension). A template is a folder with `template.yaml`
(checked with zod: document types, an ontology file, the research basis, a checklist of items with
criteria and an escalation list, seed questions, a report title). Built-in templates ship in
`extensions/templates/templates/`; `~/.myllama/templates/<id>/` adds or replaces them. Applying one
copies it into `projects/<id>/` and stores the setup (`tmpl_projects`: template, target company,
deal-room folder, model, each step's state). The browser makes the project, adds the folder as a
library root and turns the library on before applying, since those are core routes. `Pipelines`
runs the steps in the background, one pipeline per project; each can be run again from itself or
alone:

1. **index** waits until every file under the root is indexed.
2. **classify** asks the model once per file (title and the first 4,000 characters) for a type and a
   one-line summary (`tmpl_documents`).
3. **graph** calls `knowledgeGraph.setup`, which reuses or makes a graph named after the deal, imports
   and applies the ontology, writes the project's research basis with that graph, and starts the
   extraction, then follows `knowledgeGraph.extraction()`.
4. **checklist** answers each item level by level (`nextLevel`):
   - **library:** six passages from `library.search(…, {roots: [folder]})`.
   - **web:** those plus four results of the configured search, two of them fetched. The query is the
     item's `web` with `{target}`, masked when the project masks names for an online model.
   - **research:** a deep research run started on the server through `researchWorkspace.ask`, whose
     report's claims become the sources' text.

   The model answers from numbered sources with a status, a finding citing `[n]`, a confidence and a
   quote per citation. `judge` checks the criteria: decisive status, distinct valid sources, quotes
   found in their sources (compared without spaces, punctuation or case), and confidence. The first
   good attempt ends the item; otherwise `settle` keeps the most decisive one. All attempts are
   stored (`tmpl_checklist`).
5. **questions** seeds the Research tab (`researchWorkspace.seed`, skipping questions already there).
6. **report** builds the checklist, documents and the graph's parties and obligations
   (`knowledgeGraph.entities`) with one `SourceList`, has the model write only the summary from the
   checklist, and writes a project document (a new version each time).

`researchWorkspace.ask` makes the project chat (user and assistant nodes) itself and starts the job
with `clarify: false`, the project's system prompt, the library on, and the web when a search is set
up (`search.provider()`). An online model always gets names and identifiers masked.

*Not built:* a separate (cheaper or local) worker model, the automatic review pass, sub-agents in
templates.
