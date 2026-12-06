# Design questions

Design questions for myllama, with their answers, the assumptions behind each answer, and comments.
Open questions are the gaps still to close; answered ones stay here so the reasoning can be found
later, and so an answer can be reopened when an assumption turns out wrong. DESIGN.md and ARCH.md describe what is
built; this file records why, and what is still undecided.

Each entry has a **status**: *open* (no answer yet), *proposed* (an answer suggested, not confirmed),
or *answered* (decided, with the date). IDs are stable; new questions get the next number.

| ID | Question | Status |
|---|---|---|
| G1 | Web app or desktop shell | open |
| G2 | Where the library's folders live | open |
| G3 | Default local models | open |
| G4 | Search backend | answered |
| G5 | Agent mode for subscriptions | answered |
| G6 | WYSIWYG editing | open |
| G7 | Canvas default | answered |
| G8 | Project documents' default mode | answered |
| G9 | Knowledge graph scope | decided |
| G10 | Entity types | answered |
| G11 | What "perform graph" means | open |
| G12 | LLMWiki as a tool or a pattern | answered (M44) |
| G13 | Code that runs on this machine | answered |
| G14 | "Find the best" in context management | open |
| G15 | Workflow format | answered |
| G16 | The agent's terminal | proposed |
| G17 | Services, plugins or a modular monolith | answered |
| G18 | Folder and package layout | answered |
| G19 | What stays in the backend | answered |
| G20 | Dependencies and the lockfile's size | answered |
| G21 | Masking by list or by detection | answered |
| G22 | Name detection engine and thresholds | answered |
| G23 | Local voice or cloud speech APIs | answered |
| G24 | Version numbers | answered |
| G25 | Document names | answered |
| G26 | pnpm scripts or just | answered |
| G27 | Code-metric limits | answered |
| G28 | Measuring development time | open |
| G30 | Security findings left open (M28) | open |
| G31 | Message parts that belong to extensions | open |

---

## Product

### G1 Web app or desktop shell
- **Question:** Stay a localhost web app, or wrap it in a desktop shell (Tauri) for a dock icon and a
  global shortcut?
- **Status:** open
- **Answer so far:** a localhost web app; documents pop out into browser windows.
- **Assumptions:** one user on one Mac; the browser is good enough as the window.
- **Comments:** a shell would also give a global "ask" shortcut and native notifications; it adds a
  build and signing step.

### G2 Where the library's folders live
- **Question:** Which folders are the shared library, and how are cloud-synced folders handled?
- **Status:** open
- **Assumptions:** folders are read in place and watched.
- **Comments:** iCloud and Dropbox folders hold placeholder files that aren't downloaded; the indexer
  needs to skip or fetch them.

### G3 Default local models
- **Question:** Which Ollama models are the defaults for chat, summaries and embeddings?
- **Status:** open
- **Assumptions:** the defaults affect compaction, research and name detection.
- **Comments:** name detection already picks the smallest local model of 7–15B parameters (G22);
  the same rule may suit summaries.

### G4 Search backend
- **Question:** Which web search does myllama use?
- **Status:** answered (2026-11-27)
- **Answer:** all of them, in order: "auto" picks SearXNG if one runs, then a Brave or Tavily key,
  then DuckDuckGo and Wikipedia (no key). Models with their own search can use it instead.
- **Assumptions:** a free path must always work; a local SearXNG is the most private.

### G5 Agent mode for subscriptions
- **Question:** Should Claude Code and Codex work in folders (agent mode), or only chat?
- **Status:** answered (2026-11-28, M11; any tool-calling model since M22)
- **Answer:** in scope, per chat, with approvals shown in the answer.

### G6 WYSIWYG editing
- **Question:** Is source plus live preview enough, or should the editor and canvas also edit rich text?
- **Status:** open
- **Comments:** a second editing model can reformat Markdown on save.

### G7 Canvas default
- **Question:** Do models put deliverables in the canvas by themselves?
- **Status:** answered (2026-11-28)
- **Answer:** `auto`: yes; `off` keeps everything in the chat. `ask` isn't built.

### G8 Project documents' default mode
- **Question:** How do a project's documents reach its chats by default?
- **Status:** answered (2026-11-28; by handle since M21)
- **Answer:** pinned, with a warning above 25% of the window; since M21 a project can choose
  documents whole, by handle, or hybrid.

## Knowledge and research

### G9 Knowledge graph scope
- **Question:** One knowledge graph per project, a global one, or both?
- **Status:** decided (2026-12-01)
- **Answer:** named graphs, each with its files, its ontology version and its model, and frozen
  snapshots of each (ROAD.md M16). A project sets which graph, snapshot and part of it its deep
  research starts from, by what the research is for (ROAD.md M17). The library's graph from M15 is
  the first named graph and the default where a project sets nothing.
- **Assumptions:** projects are the unit of work (a deal room, a trip); the same files can be read
  into different graphs with different ontologies or models, and results must say which they used.

### G10 Entity types
- **Question:** A fixed starter set of entity types, or only what each project defines?
- **Status:** answered (2026-12-01)
- **Answer:** both: a starter set the model may extend while a graph has no schema (M15), and a
  graph's own classes once it uses an imported ontology or an edited schema (M16), which then limit
  extraction to them.

### G11 What "perform graph" means
- **Question:** The idea was cut off: graph queries (paths, neighbours), graph algorithms
  (centrality, communities), or answering from the graph (GraphRAG)?
- **Status:** open
- **Comments:** the plan has queries and answering from the graph; algorithms would come later.

### G12 LLMWiki as a tool or a pattern
- **Question:** Integrate a specific tool, or build the pattern of a wiki the model keeps up to date?
- **Status:** answered (M44)
- **Answer:** the pattern, built in M44: one Markdown page per important entity, versioned as a
  canvas document, updated only by adding cited paragraphs, so the user's edits are never
  overwritten.

### G14 "Find the best" in context management
- **Question:** The idea was cut off: the best model for a step, the best passages to pull, the best
  context policy for a project, or something else?
- **Status:** open

## Agents and code

### G13 Code that runs on this machine
- **Question:** Is a browser sandbox (Pyodide) enough for code, or should models run code locally
  from the start?
- **Status:** answered (M32, 2026-12-02)
- **Comments:** local execution needs an OS sandbox (macOS sandbox-exec) or containers.
- **Answer:** a skill's scripts run on this machine only in agent mode, in the chat's folder, after
  you allow each run, under macOS's sandbox-exec: no network, writes only in the chat's folder and
  the temporary folders, reading allowed (interpreters need their own files). Outside agent mode the
  model tells you what to run. Notebooks stay in the browser (Pyodide); `run_command` stays
  unsandboxed with its guardrails and approval (G16). Containers aren't needed for this.

### G15 Workflow format
- **Question:** How are fixed workflows written?
- **Status:** answered (2026-11-28, M22)
- **Answer:** YAML files in `workflows/` (global or per project).
- **Comments:** a visual editor is still open.

### G16 The agent's terminal
- **Question:** A real terminal for agents, and a sandbox for their commands?
- **Status:** proposed
- **Answer so far:** a command box (your commands run in the folder, not interactive) and guardrails
  on the agent's commands instead of a sandbox.
- **Comments:** open: a real terminal (PTY) and an OS sandbox for agents' commands.

## Architecture and code

### G17 Services, plugins or a modular monolith
- **Question:** Split myllama into services, add a plugin system, or keep one server with modules?
- **Status:** answered (2026-11-29, with M34; first answered 2026-11-28 for M20)
- **Answer:** a modular monolith: one server process; features as modules on one hook bus; heavy or
  non-JavaScript work in supervised local services (Python worker, whisper.cpp, Ollama, agent CLIs).
  Since M34, non-core features are first-party **extensions as packages** (`extensions/`), loaded at
  startup through a versioned extension API with UI slots and a manifest (ARCH.md §2.1). Extensions
  installed by the user while myllama runs come only after the security review (M28); until then
  outside code comes in through open interfaces (MCP, OpenAPI tools, skills).
- **Assumptions:** one user, one machine, one SQLite file; separate services would add network hops
  and split state for nothing. Third-party code inside the server needs a stable API (M34 gives the
  first-party one) and isolation (not before M28).
- **Comments:** revisit if myllama becomes multi-user or runs on a server, and when user-installed
  extensions are wanted (after M28).

### G18 Folder and package layout
- **Question:** How are the apps and packages named and split?
- **Status:** answered (2026-11-29)
- **Answer:** `apps/backend` and `apps/frontend` (not a top-level `src/`, which would give paths like
  `src/backend/src`), and `packages/` for everything shared, including the server's parts: `common`,
  `kernel`, `store`, `stats`, `documents`, `tools`, `retrieval`, `privacy`, `research`, `agents`.
- **Assumptions:** `apps/` + `packages/` is what pnpm and TypeScript tooling expect; "shared" would
  mislabel packages that only the backend uses.
- **Comments:** packages export their modules by path (`@myllama/privacy/pseudonyms`) and never import
  the backend; `pnpm metrics` checks for import cycles.

### G19 What stays in the backend
- **Question:** Which parts of the server stay in `apps/backend` rather than in packages?
- **Status:** answered (2026-11-29)
- **Answer:** the wiring (`kernel/feature.ts`, which connects every backend class), features and
  routes, the chat's reply and round loop, context assembly, settings, projects, skills and MCP. Since
  v0.5.1 the library index, uploads and documents are packages, behind small interfaces.
- **Assumptions:** these need the app's settings and services; moving them would only move the
  coupling.
- **Comments:** a candidate for a later split once their dependencies are behind interfaces.

### G20 Dependencies and the lockfile's size
- **Question:** The lockfile is large (about 600 packages); should dependencies be trimmed?
- **Status:** answered (2026-11-29)
- **Answer:** keep them. A fifth of the entries are binaries for other platforms (only this Mac's are
  installed); about 58 are Mermaid's add-ons (diagram types, layouts, hand-drawn style, icons), which
  Mermaid requires as a whole; there are no font packages (KaTeX ships its fonts inside).
- **Assumptions:** diagrams are a real feature; lockfile size costs nothing at runtime.
- **Comments:** cheap improvements if wanted: skip pdfjs-dist's optional `@napi-rs/canvas`
  (11 entries, only for drawing PDF pages), `pnpm dedupe`, and loading Mermaid and Shiki's grammars
  only when a chat needs them (smaller bundle, same lockfile).

### G21 Masking by list or by detection
- **Question:** Do names have to be listed to be masked?
- **Status:** answered (2026-11-28, M13)
- **Answer:** no: names found by detection are masked too, with a lasting placeholder and a notice
  to review them. The list remains the guarantee.
- **Assumptions:** detection misses some names (both engines missed a one-word company in tests).

### G22 Name detection engine and thresholds
- **Question:** Which engine finds names, and how sure must it be?
- **Status:** answered (2026-11-28)
- **Answer:** GLiNER in the Python worker when installed (about 50 ms per message), else a local model
  of 7–15B parameters. GLiNER keeps people from 0.3, places from 0.5, organizations from 0.7.
- **Assumptions:** the thresholds come from about eleven test texts in German, English and French.
- **Comments:** small chat models (3B) took capitalized German nouns for names and followed
  instructions inside the text; revisit thresholds with more languages.

### G23 Local voice or cloud speech APIs
- **Question:** Use cloud speech-to-speech APIs (OpenAI Realtime and the like) for voice?
- **Status:** answered (2026-11-28, M24 built on it)
- **Answer:** no: dictation with whisper.cpp, reading aloud with system voices or Kokoro, all local.
- **Assumptions:** speech-to-speech APIs would bypass myllama's pipeline (tools, library, masking,
  memory, history).

### G31 Message parts that belong to extensions
- **Question:** A research run's progress (`ResearchState`, `ResearchLimits`) and the assistant's
  report (`AssistantReport`) are kinds of message part and stream event in `@myllama/core`, though
  the research and assistant extensions produce them. Should extensions declare their own parts?
- **Status:** open
- **Options:** (a) keep them in core, as now; (b) a generic part `{ type: "ext"; ext: string; data:
  unknown }` that the core stores and streams as it is, and the extension's web part draws; (c) types
  added to core by declaration merging from each extension.
- **Assumptions:** voice, stars and API types left core in v0.9 (docs/assure/design-issues.md D1);
  these two stayed because the frontend's message view and the extension API's web types name them.
- **Comments:** (b) also lets the frontend stop knowing the research and assistant cards; it needs a
  slot in `ChatContribution.message` for drawing a part.

## Process

The process these answers belong to is described in [SDLC.md](SDLC.md).

### G24 Version numbers
- **Question:** How are versions numbered?
- **Status:** answered (2026-11-29)
- **Answer:** tags on main: v0.0.x for M1–M3, v0.1.x for M4–M6, v0.2.x for M7–M12, v0.3.x for M13,
  v0.4.x from M20, v0.5.x the package structure, v0.6.0 the extensions (M34); planned v0.6–v0.9 for
  the four phases in ROAD.md §5, one version per milestone. A `.0` version starts a line of work and
  gets a longer entry in RELEASE.md.
- **Comments:** `just release X.Y.Z "message"` tags only when RELEASE.md has the entry.

### G25 Document names
- **Question:** Upper or lower case for documents?
- **Status:** answered (2026-11-29)
- **Answer:** documents with a fixed role are lower case (`user-guide.md`, `static-analysis.md`);
  documents that keep changing during development are upper case (`IDEA.md`, `SDLC.md`, `ARCH.md`, `SEC.md`, `DESIGN.md`, `ROAD.md`, `RELEASE.md`,
  `GAPS.md`), as is `README.md`.

### G26 pnpm scripts or just
- **Question:** Replace pnpm scripts with a justfile?
- **Status:** answered (2026-11-29)
- **Answer:** both: pnpm scripts for Node tasks (dev, test, typecheck, metrics), a justfile for
  everything around them (instances, the worker, SearXNG, PDFs, releases), calling pnpm where Node is
  involved.
- **Assumptions:** agents and editors expect `pnpm test`; the justfile adds the routines that were
  typed by hand.

### G27 Code-metric limits
- **Question:** Which code metrics are enforced, and at what level?
- **Status:** answered (2026-11-29)
- **Answer:** a test fails when a function goes above complexity 50 or an import cycle appears.
- **Assumptions:** 50 is where a function becomes hard to change safely; the stricter target is 20,
  not enforced (44 functions are between 21 and 50).
- **Comments:** lower the limit as hotspots are split (docs/static-analysis.md lists them).

### G28 Measuring development time
- **Question:** How much active development time did each version take, without idle time?
- **Status:** open
- **Answer proposed:** from Claude Code's session logs: merge all sessions' message timestamps into one
  timeline, count gaps under a threshold (about 10 minutes) as active, count parallel sessions once
  (wall-clock) and also as summed agent time, and assign the time to versions by their tag timestamps.
- **Assumptions:** the logs are still on this machine; reading time without messages counts as idle;
  work outside Claude Code isn't in them.
- **Comments:** report how much the total changes between a 5- and a 15-minute threshold.

### G29 Packages that are bundles
- **Question:** `agents` (5 parts), `research`, `stats` and `kernel` (3 each) are packages whose files
  don't import each other. Split them up by feature, regroup them, or keep them?
- **Status:** decided
- **Answer:** keep them as themed bundles.
- **Assumptions:** each part is used from the backend only, through its own entry file, so a bundle
  costs nothing at runtime and keeps related code findable in one place. Regrouping for modularity Q
  would gain at most +0.015 (docs/static-analysis.md).
- **Comments:** revisit if a part grows its own dependencies or a second user, or if `just metrics`
  shows parts of a bundle starting to import each other in both directions.

## Security

### G30 Security findings left open (M28)
- **Question:** The M28 review's low findings that weren't fixed (SEC.md, "The M28 review"): fix them
  later, or accept them?
- **Status:** open
- **The findings:**
  - S6: error messages from providers and SDKs reach the page as they are (they may hold a URL or a
    piece of a response).
  - S14: a published calendar's secret address is kept in `calendar.yaml`, not the Keychain.
  - S19: Claude Code's path guardrail doesn't follow links, and Claude Code reads the folder's own
    `.claude/settings.json`, so a cloned folder can bring hooks and allow rules.
  - S20: agent commands and your own rule commands get the server's whole environment.
  - S25: the UI itself has no Content-Security-Policy.
  - S26: uploads have no limits on decompressed size or page count, and the worker no resource limits.
  - S28: tool descriptions aren't masked, and embeddings go to the configured Ollama address even when
    it isn't on this Mac.
- **Assumptions:** one person on their own Mac; the model is the likely attacker, through text it
  reads, and none of these lets it act without a click or a setup it can't make itself.
- **Comments:** S25 is the one worth doing next, since every other rendering fix is a single check
  that a CSP would back up; S19 matters when agents work in folders cloned from elsewhere.

