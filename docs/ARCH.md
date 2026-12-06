# Architecture of myllama

The architecture: the stack, the apps and packages and what may depend on what, the structure
decision behind them, configuration files and the server's API. [DESIGN.md](DESIGN.md) describes
how each capability works; [ROAD.md](ROAD.md) what comes next; [IDEA.md](IDEA.md) why.

---

## 1. Architecture

```mermaid
flowchart LR
  subgraph Browser["Web UI (React + Vite)"]
    Chat[Chat view] --- Side[Sidebar: chats / projects]
    Chat --- Meter[Context meter]
    Settings[Settings UI]
  end

  subgraph Server["myllama server (Node 24, TypeScript, Hono)"]
    API[REST + SSE API]
    Conv[Conversation tree service]
    Ctx[Context assembler + token accounting]
    Skills[Skills index]
    Priv[Privacy: pseudonyms + masking]
    Router[Provider router]
    Tools[Tool runtime + MCP client]
    Jobs[Jobs: deep research, library indexing, graph extraction]
    Mem[Agent memory + knowledge graph]
    Cfg[Config service: file watcher + schema]
  end

  subgraph Providers
    Local[(Local: Ollama)]
    APIs[APIs: Anthropic, OpenAI, Mistral, OpenAI-compatible]
    Subs[Subscriptions on this machine: Claude Code, Codex, Vibe]
  end

  subgraph Py["py-worker (Python, optional)"]
    Extract[Extraction, OCR, name detection, voices, image redaction]
  end

  DB[(SQLite: myllama.db, FTS5, sqlite-vec)]
  FS[[~/.myllama/ files]]
  Lib[[Library folder]]

  Browser <-->|HTTP + SSE| API
  API --> Conv --> DB
  API --> Ctx --> Priv --> Router --> Providers
  Skills --> Ctx
  Router <--> Tools
  Jobs --> Py
  Jobs --> DB
  Cfg <--> FS
  Jobs --> Lib
  Mem --> Ctx
  Mem --> DB
```

### 1.1 Stack

| Layer | Choice | Why |
|---|---|---|
| Monorepo | pnpm workspaces (no task runner needed); TypeScript 7, Vitest, Biome (lint and format) | shared types between UI and server |
| UI | React 19, Vite, Tailwind v4 (+ typography), TanStack Query; hand-written components (shadcn/ui and a state library only if needed later) | fast, conventional |
| Markdown rendering | `react-markdown` + remark-gfm + remark-math/rehype-katex + Shiki + Mermaid, `rehype-sanitize` | code, math, tables, diagrams; safe by default (DESIGN.md §2.6) |
| Markdown editor | CodeMirror 6 (`@codemirror/lang-markdown`, YAML frontmatter, search, optional vim keys) + live preview with the shared renderer | light, fast, plain-text source of truth (DESIGN.md §12.1) |
| Charts (stats) | hand-written SVG charts with a validated colour palette (no chart library) | token/cost charts (DESIGN.md §3.6) |
| Document export | Pandoc (if installed) for DOCX; PDF by printing the HTML; built-in HTML and Markdown export | DESIGN.md §12.2 |
| Server | Node 24+ + Hono, run with `tsx`; zod for all I/O | small, typed, SSE-friendly |
| DB | SQLite via Node's built-in `node:sqlite` (no native build), plain SQL with `PRAGMA user_version` migrations; FTS5 for keyword search; `sqlite-vec` (loaded as an extension) for vectors | one file, no daemon, hybrid search in one query |
| Python worker | FastAPI on a Unix socket, managed by the server; `uv` for env | best document extraction libs are Python |
| Extraction libs | `pdfplumber` and `pypdfium2` (PDF text, tables, page images; PyMuPDF as an optional extension), `markitdown` (Office), `ocrmac` (Apple Vision OCR for scans); web pages are read by the server's own HTML-to-text | quality first, fast fallback second |
| Embeddings | Ollama `/api/embed` (e.g. `qwen3-embedding:0.6b`; the first installed embedding model by default) | offline by default |
| Provider SDKs | `@anthropic-ai/sdk`, `openai`, `@mistralai/mistralai` (APIs); `@anthropic-ai/claude-agent-sdk` (Claude subscription), `@openai/codex-sdk` (Codex); the `vibe` CLI run headless (Mistral subscription) | DESIGN.md §1 |
| MCP | `@modelcontextprotocol/sdk` (MCP client and the host-tool servers) | DESIGN.md §10 |
| Packaging | `pnpm dev` (server + Vite) or `pnpm start` (build, then the server serves the UI); a `myllama` CLI and a Tauri shell are not built | the browser is the app first |

The Python worker is **optional**: without it, extraction falls back to TypeScript (`pdfjs-dist`,
`mammoth`, `@mozilla/readability`) with lower quality on tables and scans. The server detects the
worker at startup and shows its status in Settings.

### 1.2 Repo layout (`myllama/`)

```
myllama/
  apps/
    backend/             # Hono server: features/, routes/, chat/ (the streamed reply, the round loop), context
                         # assembly, settings, projects, skills, MCP and the wiring (kernel/feature.ts,
                         # kernel/extensions.ts)
    frontend/            # React UI: components/{chat,canvas,settings,pages,ui}, hooks/ (the chat view's
                         # state), extensions.ts (loads the extensions' browser parts), api.ts, router.ts
    memeval/             # memory evaluation (M38): LongMemEval questions through /api against fresh
                         # instances, judged and reported (`just memeval`)
  extensions/            # features as packages (M34), each with server/, web/ and its tests:
    agent-memory/ apis/ knowledge-graph/ memory/ notebook/ notes/ openai/ rdf/ research/
    stars/ templates/ voice/
    optional/            # used at your own risk, linked in with `just extension add`: claude-code/
                         # codex/ vibe/ pymupdf/
  packages/
    core/                # shared types: messages, events, context, settings, usage
    providers/           # adapters: ollama, anthropic, openai, mistral, claude-code, codex, vibe; hostMcp
    search/              # web search providers (SearXNG, Brave, Tavily, DuckDuckGo, Wikipedia)
    markdown/            # shared streaming-safe renderer (chat, canvas, editor preview)
    editor/              # CodeMirror 6 markdown editor
    common/              # small server-side helpers: paths, YAML files, atomic writes, JSON in replies, globs
    kernel/              # the hook bus, supervised local services (M20) and the event bus (SSE)
    store/               # the SQLite database (db.ts, migrations, row helpers)
    stats/               # usage events, prices and costs, statistics and budgets
    documents/           # canvas documents and the <document>/<edit> stream parser and writer
    tools/               # built-in tools, document tools by handle (retrieval.ts), page excerpts
    retrieval/           # the library index, uploads and extraction (worker client), chunking, scratch store
    privacy/             # masking, name detection, pseudonyms (M13)
    research/            # the research engine, citation checks, page fetching
    agents/              # workspace tools, guardrails, rules, workflows, tools from OpenAPI specs
    extension-api/       # what an extension may use (M34): manifest, server context, UI slots, HTTP helpers
    ui/                  # browser pieces the app and extensions share: icons, settings kit, requests, events
  services/
    py-worker/           # FastAPI service (uv project): extraction, OCR, web pages, GLiNER, Kokoro,
                         # words in images and blacking them out (M30)
    searxng/             # optional local SearXNG (Docker)
  config.example/        # sample ~/.myllama files
  docs/                  # IDEA, ARCH (this file), DESIGN, ROAD, GAPS, SEC, SDLC, RELEASE, user-guide, static-analysis, images/
  README.md
```

The server's modules live in packages (§2). A package exports its modules
by path (`@myllama/privacy/pseudonyms`), and only the ones listed in its package.json `exports`; a
module not listed there is the package's own. It depends only on `core`, `common` and packages below it, and
never on `apps/backend`; there are no import cycles (`pnpm metrics` checks). `kernel/feature.ts`, the
contract that wires every backend class together, stays in the backend; so does context assembly,
which needs the app's settings, projects, project documents, skills and providers (GAPS.md G19). The
library, uploads and the worker client take their settings and providers through small interfaces
(`LibraryConfig`, `LibraryProviders`). Route files are in `apps/backend/src/routes/`, the frontend is in
feature folders, and `core` is split by domain. Packages keep their own unit tests; tests that need backend modules stay in `apps/backend`.
Extensions (§2.1) import `@myllama/extension-api`, `@myllama/ui` and library packages, never the apps
(a test checks).

### 1.3 Code map (backend and its packages)

| Area | Files |
|---|---|
| Chat | `chat/handlers.ts` (endpoints), `chat/reply.ts` (one streamed reply: context and compaction, research, search first, the model's rounds), `chat/toolRunner.ts` (tools for the turn, running a call, an agent's rows and approvals), `chat/presearch.ts`, `chat/skillRequests.ts`, `chat/models.ts`, `chat/http.ts` |
| Context | `context.ts` (assembly, meter, calibration), `compaction.ts` + `compactRoutes.ts` |
| Model calls | `modelCalls.ts`: every model call, a chat's reply included (its rounds, sub-chats and workflow steps; rewrites, claim checks, compaction, sampling, the helper model, the extensions' `ctx.models.ask`/`stream`), masked, held to the budgets (a chat's reply only warns) and counted |
| Providers | `providers.ts` (config → adapters, billing), `ollamaAdmin.ts` (Local models), `huggingface.ts` (GGUF repositories, M25), `packages/providers`: `ollama.ts`, `anthropic.ts`, `openai.ts`, `mistral.ts`, `claudeCode.ts`, `codex.ts`, `vibe.ts`, `hostMcp.ts` (myllama's tools for agents) |
| Tools | `@myllama/tools/tools` (built-ins, approvals), `mcp.ts` + `mcpRoutes.ts`, `skills.ts` + `skillRoutes.ts`, `agentRoutes.ts` |
| Documents | `@myllama/documents` (`documents`, `canvasWriter` + `docstream`: the `<document>`/`<edit>` convention), `routes/documentRoutes.ts`, `projectDocs.ts`, `files.ts` (in-app file editor) |
| Knowledge | `@myllama/retrieval`: `uploads` + `worker` (extraction), `library` + `chunk` (index, hybrid search), `search.ts` + `@myllama/research/pages` (web), `@myllama/research/citationCheck` |
| Research | `@myllama/research/research` (the runner); the research extension: `extensions/research/server/researchJobs.ts` (background jobs, checkpoints), `researchRoutes.ts`, `web/ResearchCard.tsx`; the chat reaches it through the `research` contract |
| Privacy | `@myllama/privacy`: `pseudonyms` (names, the replace/restore map, the model-call wrapper), `masking` (patterns), `nameFinder` (M13), `pseudonymRoutes.ts` |
| Data and settings | `@myllama/store/db` (store, migrations), `config.ts` (schema, YAML files), `secrets.ts`, `@myllama/stats` (`stats`, `pricing`, `usage`), `@myllama/kernel/events` (SSE to all windows) |
| Shared helpers | `@myllama/common`: `jsonReply` (JSON in model replies), `yamlFile` (edit YAML keeping comments, watch a file), `paths`, `atomicWrite`, `glob`, `plainText`, `processGroup` (stopping a command and what it started); `security.ts` (loopback only) |
| Kernel (M20) | `kernel/feature.ts` (the `Feature` contract, the `Kernel`, the loader, turning features off while running), `kernel/extensions.ts` (finding extensions, their context, M34), `@myllama/kernel/hooks` (the hook bus), `@myllama/kernel/services` (local services, `/api/services`) |
| Agents (M22) | `@myllama/agents`: `workspace` (workspace tools), `guardrails` (folder, commands, hosts, budget, `/goal`), `workflows` + `ReplyTurn.runWorkflow`, `chat/subchat.ts` (`delegate_each`) |
| Context (M21) | `@myllama/tools/retrieval` (handles, outline, read tools), `@myllama/retrieval/scratch` (per-chat store), `chat/subchat.ts` (delegate), `compaction.ts` (`keptFrom`, `keptBlock`) |
| Rules and APIs (M18) | `@myllama/agents/rules` (rule files, matching, commands) + `features/rules.ts` (the hooks), the apis extension (`server/apis.ts`: OpenAPI → tools) |
| Voice (DESIGN.md §2.7, M24) | the voice extension: `server/voice.ts` (whisper.cpp with Silero VAD, Kokoro status and `POST /api/ext/voice/speak`), worker `tts.py` (Kokoro); `web/listen.ts` (speech detection, WAV), `web/speech.ts` (the sentence reader, system voices and Kokoro, echo check), `web/useConversation.ts`, `web/TalkMode.tsx` |
| Features (M20) | `features/index.ts` (the list, in start order: core features, then the extensions), `chat.ts`, `rules.ts`, `library.ts`, `privacy.ts`, `tools.ts` (skills, MCP), `simple.ts` (settings and files, projects, canvas, stats, uploads and the worker, chat search, Ollama, agents) |
| Extensions (M34) | `extensions/agent-memory` (M37–M41), `apis`, `knowledge-graph` (M15–M17, M42–M44), `memory`, `notebook` (M19), `notes` (highlights, notes, tags, Markdown export; M23), `openai` (M26), `rdf`, `research`, `stars`, `templates` (M27), `voice`; each `server/index.ts` + `web/index.tsx` |

`index.ts` builds the kernel (settings, store, providers, projects, documents, stats, the worker,
uploads, the hook bus, the service registry) and loads the features (§2). The web app mirrors the split: `ChatView.tsx`
composes hooks (`useChatStream`, `useModelChoice`, `useToolChoices`, `useChatSettings`, `useCanvas`,
`useMessageActions`) and gives the extensions their slots; small shared pieces live in `@myllama/ui`.

---

## 2. The modular monolith

Decided 2026-11-28. myllama is **one server process** (one user, one machine, one SQLite file:
separate services would add network hops and split state for nothing), but its features are
**modules** that plug in through one contract and one set of hooks. Heavy or foreign-language work
runs in **supervised local services**, and outside code comes in through **open interfaces** only.

| Layer | What |
|---|---|
| Feature modules | A feature declares what it adds: routes, built-in tools, hooks, services. The core's are `Feature` objects in `apps/backend/src/features/`; `features/index.ts` lists them in start order, with the extensions (§2.1) after the core ones. An optional feature can be turned off with `config.yaml` `features.disabled` (Settings → Services): its hooks, tools and extension routes stop at once; one that didn't start needs a restart to turn on. `GET /api/features` shows what each added and whether it runs |
| Extensions (M34) | Features as packages in `extensions/<name>`, written against `@myllama/extension-api` only (§2.1) |
| Hook bus | `privacy`, `privacy_parts`, `context`, `expand_query`, `offer_tools`, `before_send`, `before_tool`, `after_tool`, `after_answer`, `extra_tools`, `tool_impl`, `chat_search`, `before_compact`, `conversation_deleted` (`@myllama/kernel/hooks`). Hooks run ordered by priority; a hook can change, block or note. Masking, memory, the library, user rules and guardrails use the bus |
| Local services | Processes myllama starts and watches: health, capabilities, install on demand, restart. One `Service` contract (`@myllama/kernel/services`) and a Services view in Settings; the Python worker is split only when dependencies clash |
| Outside code | MCP tools, OpenAPI tools, skills. No third-party code inside the server: extensions are first-party; ones a user installs while myllama runs need isolation and wait for the security review (M28, GAPS.md G17) |

The `Feature` contract (`apps/backend/src/kernel/feature.ts`):

```ts
interface Feature {
  id: string;                                 // "memory", "voice", "names"…
  title: string;
  optional?: boolean;                         // can be turned off in config.yaml `features.disabled`
  init?(k: Kernel): void | Promise<void>;     // create its objects; may set its service on the kernel
  hooks?(k: Kernel): FeatureHooks;            // a hook, or { fn, priority }
  tools?(k: Kernel): BuiltIn[];
  services?(k: Kernel): Service[];            // processes it needs
  routes?(app: Hono, k: Kernel): void;        // mounted after every feature started
  stop?(k: Kernel): void | Promise<void>;
}
```

### 2.1 Extensions (M34)

How to write one and which exist: [extensions.md](extensions.md).

An extension is a package in `extensions/<name>` with a `myllama` field in its `package.json`:

```json
"myllama": { "id": "voice", "title": "Voice", "api": 1, "order": 50, "server": "./server/index.ts", "web": "./web/index.tsx" }
```

- **Server part** (`export default defineExtension({ init, hooks, tools, services, routes, stop })`): it gets
  an `ExtensionContext`, narrow views of what the server shares instead of the `Kernel`: `config()`,
  `broadcast`, `secrets`, `chats` (the store methods extensions may use), `db` (for its own tables),
  `projects`, `documents`, `worker`, `models`, `search`, `budgets`, `privacy`, and `provide()` for the
  contracts the core uses (`research`: deep research jobs the chat starts, steers and follows). Its routes
  are mounted at `/api/ext/<id>` and answer 404 once it's turned off. Endpoints other programs call with
  their own credentials go at a path the extension names (`publicPath: "/v1"`, `publicRoutes`), outside
  the launch token (M26). `kernel/extensions.ts` finds the
  packages, builds the context and wraps each as a feature; a broken one is listed with its error and
  doesn't stop myllama.
- **Browser part** (`export default defineWebExtension({...})`): the app imports the parts of the
  extensions that run when the page loads (`apps/frontend/src/extensions.ts`), before it renders, so the
  slots don't change while it runs. The slots: Settings tabs (placed after a named tab), pages with a
  sidebar link, a component mounted once for the app (live events), a badge next to a chat in the
  sidebar, a section in a project's settings, a view for a document type in the canvas
  (`documentViews`, M19), and `useChat`, a hook called in every chat that returns
  what it adds there: composer items, something above the composer, header actions, an overlay over the
  messages, buttons, a block and marks (names underlined in an answer, M43) per message, slash commands, fields for the message being sent and its
  own Stop. Pieces of the app an extension uses but that stay in the app (the file editor) are provided
  through `@myllama/ui/host`.
- **Versions:** the manifest names the API version it was written for (`API_VERSION` in
  `@myllama/extension-api/manifest`, now 1); a newer one is refused with its reason.
- **Boundaries:** extensions import `@myllama/extension-api`, `@myllama/ui`, `@myllama/core` and library
  packages, never `apps/` (`kernel/extensions.test.ts` checks). Tables they used before M34
  (annotations, stars, research jobs) stay in the core's migrations; new ones would use `ctx.db`.

| Extension | Server | Browser |
|---|---|---|
| agent-memory | the memory store (`amem_*` tables: things, relations, values, facts with evidence and history), the recall card (`context`), tools `memorize`, `recall`, `relate`, `set_attr`, `query_memory`, `forget`; suggestions after each answer and their inbox (`after_answer`), episodes and reflection (`before_compact`, an idle sweep), fading and deletion along evidence (`conversation_deleted`, a daily sweep), export as JSON and JSON-LD; a `MemoryBackend` seam for other stores | the Memory graph page with the inbox and the archive, a chip per answer |
| apis | OpenAPI tools (`extra_tools`, `tool_impl` hooks) | Settings → APIs |
| memory | `context` and `offer_tools` hooks, `remember` tool | Settings → Memory, a project's memory, `/remember` |
| notes | highlights, tags, Markdown export | highlighting in answers, the tags menu, the colour dot, the Notes page |
| templates | project templates: the steps of a project made from one, the risk checklist with escalation, the report (`tmpl_*` tables) | the Templates page, a project's Template view |
| research | background jobs (`provide("research")`); a run with the Library on starts from the `knowledgeGraph` contract's basis (M17) | the Research switch with its graph choice, the run's card, following a run, Stop; a project's Research tab (the question tree, M17) |
| openai | the OpenAI-compatible `/v1` (`publicPath`, `publicRoutes`), apps and their keys (its own table), usage per app | Settings → Other apps |
| rdf | the `rdf` contract: Turtle, N-Triples, TriG, N-Quads (n3), RDF/XML, JSON-LD (no remote contexts) | none (Settings → Services) |
| knowledge-graph | named graphs (one in myllama's database, the rest in `knowledge-graphs/*.db`), snapshots, imported ontologies, Obsidian vaults; entities, relations and their mentions in library files (`kg_*` tables), extraction runs, the `graph_search` and `graph_neighbors` tools (`offer_tools` with the library), a Knowledge graph part per turn (`context`), other names for library searches (`expand_query`), exports ; the `knowledgeGraph` contract (a research run's basis, M17) | the Knowledge graph page; the `graph` canvas view (Cytoscape.js); a project's Research basis section |
| notebook | outputs per version (`notebook_outputs`), the notebook type in the canvas instructions (`context` hook, `canvasTypes`) | the notebook view: cells run with Pyodide in a sandboxed iframe |
| stars | starring answers | the star button, the Starred page |
| voice | whisper.cpp, Kokoro (services), the `text_to_speech` tool (M25) | dictation, Talk, read aloud, Settings → Voice; tool files play in the answer |

**Optional extensions (M35).** `extensions/optional/` holds the extensions used at the user's own risk:
the providers `claude-code`, `codex` and `vibe`, and `pymupdf`, which plugs PyMuPDF into the worker as
its PDF engine (`ctx.worker.addRuntime()`: packages for `uv run --with` and environment variables). The
providers' server part returns `providers: () => [{ type, create(entry) }]`; the registry
(`apps/backend/src/providers.ts`) builds an entry of that type from the factory, and lists a
subscription type with no extension as "not added". They are **not loaded from the repository**: the
loader reads `extensions/` and `~/.myllama/extensions/`, and `just extension add <name>` links one into
the latter. Their manifest has a `risk` field (whose terms apply, a link to them, what the extension
uses, a note); until the user accepts it in Settings → Providers (`termsAccepted` in providers.yaml,
`PUT /api/providers/:id/terms`), the provider stays unavailable. Their SDKs
(`@anthropic-ai/claude-agent-sdk`, `@openai/codex-sdk`) are dependencies of the extensions only; shared
parts (the host-tools MCP server, transcripts, stream timing) stay in `@myllama/providers`.

### 2.2 Planned in the v0.8 line

What phase 3 (ROAD.md §5) changes in the structure. The v0.8 and v0.9 lines also tidy the design: the
concepts each part implements (DESIGN.md, "Concepts it implements") should be visible in the module
names, the hooks and the UI, so myllama reads as a reference implementation.

| Milestone | Where it goes |
|---|---|
| M30 privacy coverage (built, v0.8.0) | `@myllama/privacy/images` and `NameMap.withImages` in the masking wrapper; worker `redact.py` (`/ocr-words`, `/redact`); `AgentRequest.ownTools` for agents that can turn their own file tools off |
| M31 retrieval quality (built, v0.8.1) | a cross-encoder reranker in the worker, reading passages in windows, (an optional `rerank` extra, like GLiNER) after fusion in `Library.search`; folder scopes filtered in SQL before ranking, stored per chat with a project default; project documents and long attachments in the same index, scoped to their project or chat; audio attachments transcribed through the voice extension's whisper.cpp; `apps/rageval`, a 30-question eval over a pinned copy of `docs/` |
| M32 MCP and skills complete (built, v0.8.2) | `mcp.ts` reads servers' resources and prompts and answers sampling through `chat/sampling.ts`; `mcpAuth.ts` (OAuth client, `/api/mcp/oauth/callback`); `ComposerPicker.tsx` (`@`, `/`); `project.yaml` `skills.off/on`; `run_skill_script` in `@myllama/agents/sandbox` (sandbox-exec, GAPS.md G13 answered) |
| M33 everyday polish (built, v0.8.3) | `chat/running.ts`, a registry of answers that run apart from their request (`/api/answers/running`, `/follow`, `/api/nodes/:id/stop`); `features/helper.ts` on `after_answer` (titles, `next_prompt` events) with a local model; `chat/rewrite.ts` (`/api/rewrite`, ⌘K in the canvas) and `chat/offers.ts` (`document_offer` parts for `canvas.auto: ask`); `yamlCheck.ts` and the editor's YAML mode |
| M36 images | an `images` extension (a tool, a composer mode, image documents with versions) once Ollama serves image models; diffusers in the worker as the fallback |
| M46 API integrations learned once (built, v0.8.5) | `define_api`, `api_call`, `save_api` in the `apis` extension (`learn.ts`), drafts checked and written as OpenAPI specs by `extensions/apis/server/learnApi.ts`; profiles as `api` proposals in agent memory through the `memoryInbox` contract, decisions back through `apiProfiles`; keys asked for in the chat through `ToolContext.askSecret` (`chat/keyRequest.ts`); `offer_tools` gets the message and whether web search is on |
| M45 personal assistant (built, v0.8.6) | the `assistant` extension (strict instructions, `before_send` for online models, an `assistant_report` part from `after_answer`); project `reads` (`Projects.reads`, `ctx.projects`), seen by agent memory, `memory.md` and the graph; `facts` parts in the `context` hook merged after the graph part (`facts.ts`), `local` ones kept from online models; the `calendar` extension (`.ics`, recurrences, date phrases); Assistants in the sidebar |
| M28 security review (built, v0.9.0) | `security.ts` (Origin on myllama's ports, `Sec-Fetch-Site`, body limits); one-time sign-in codes in `launchToken.ts`; `@myllama/common/net` (local addresses, `hostKind`, `publicOnly` checks the connected address); the API gate asks for local hosts (`gateApiCall`, `local:` in apis.yaml, `ToolVerdict.always`); `web_fetch` asks for unnamed addresses (`urlSeen`); `sandbox.ts` profile with hidden places, `sandboxArgv` for rule commands and MCP servers; `just audit` |
| M29 (v0.9) | a check against the live provider APIs |

---

## 3. Configuration

### 3.1 `~/.myllama/` layout

```
~/.myllama/
  config.yaml          # general: UI, defaults, library roots, search backend, compaction, server port
  providers.yaml       # endpoints and enable flags (no secrets)
  models.yaml          # model aliases, favorites, per-model overrides (num_ctx, pricing, effort levels)
  mcp.yaml             # MCP servers (Claude Desktop-compatible shape)
  pseudonyms.yaml      # names and masking patterns for online models (DESIGN.md §11)
  secrets.env          # fallback secret store (chmod 600) — only if Keychain unavailable
  AGENTS.md            # global system prompt
  projects/<slug>/...  # see DESIGN.md §3.3 (project.yaml, AGENTS.md, prompts/, docs/, skills/)
  skills/<name>/SKILL.md
  claude-code/ codex/ vibe/  # empty working folders for the subscription providers' chat sessions
  data/
    myllama.db         # conversations, nodes, documents + versions, usage events, library index,
                       #   research jobs, skill usage, masked values
    files/             # content-addressed uploads + extraction cache
    research/          # notes and sources of deep research runs
```

### 3.2 Rules

- **One schema** (zod in `packages/core`) defines every config file. The server validates on load and
  on every write; invalid files keep the last good config and show an error banner with file:line.
- **Settings UI is generated from the schema** (sections, descriptions, defaults), and writes back to
  the same YAML files, preserving comments (`yaml` package's document API).
- **Hot reload**: a file watcher reloads on external edits; the UI updates live.
- **Secrets**: API keys are stored in macOS Keychain (`@napi-rs/keyring`) under service `myllama`;
  config files reference them as `${keychain:anthropic}` or `${env:ANTHROPIC_API_KEY}`. The UI shows
  keys masked with a Test button (calls the provider's models endpoint). Keys never go to the browser
  after being saved.
- **Precedence**: env vars > `~/.myllama/*.yaml` > built-in defaults. A project's `project.yaml`
  overrides defaults for chats in that project.
- `config.example/` in the repo mirrors the layout with commented defaults. Every file is optional
  and created when first edited in the app; there is no `myllama init`.

---

## 4. Server API

Hono, all under `/api`, JSON unless noted; SSE streams carry `ServerChatEvent`s.

```
info, models, events (SSE: config, files, documents, research, MCP, skills, pseudonyms → all windows)

conversations       GET list · GET/PATCH/DELETE :id · GET :id/documents · GET :id/usage · POST :id/compact
messages            POST /messages (SSE) · POST /nodes/:id/edit (SSE) · /retry (SSE) · /branch · /check-citations
steer               POST /nodes/:id/steer   (a running answer or research job; 409 when it isn't running)
search              GET /chats/search?q=    (chats whose messages, title, highlights and notes contain every word; chat tags)
rules               GET /rules   (the rules, problems in the files, recent firings)
services            GET /services · POST /services/:id/restart   (local services)
keep                PUT /nodes/:id/keep {kept}   (kept word for word through compaction)
workflows           GET /workflows?projectId=
workspace           GET /conversations/:id/workspace/files · …/file?path= · POST …/run {command}  
features            GET /features   (each feature and extension: on/off, running, its hooks, tools and services)
                    POST /tool-approvals/:id · POST /context (meter and "View context")
session             POST /session {token} (sets the cookie; no token needed) · GET /session · POST /session/rotate   (M26)
agent               POST /agent/folder · /agent/choose (macOS dialog) · GET /agent/recent

extensions (M34), under /ext/<id>; 404 while the extension is turned off:
  stars             GET / · PUT /nodes/:id {starred}
  notes             GET /annotations?conversationId=&tag= · POST · PATCH/DELETE :id · GET /tags
                    GET /chats/:id/export (Markdown with highlights) · GET /export?tag=
  memory            GET /?projectId= · POST / {text, projectId?}
  voice             GET / (dictation, Silero VAD, Kokoro and its voices) · POST /transcribe (multipart audio → {text, model, ms}) · POST /speak {text, voice, speed} → audio/wav
  apis              GET / · POST / · PUT /:name/operations · PUT /:name/enabled · POST /:name/reload · DELETE /:name
  templates         GET /templates · POST /projects/:pid/apply {templateId, target, folder, modelRef} · GET/PATCH /projects/:pid · POST /projects/:pid/run {from?, only?, items?} · /projects/:pid/stop
  research          GET /:nodeId · POST /:nodeId/stop · /:nodeId/resume (SSE) · /:nodeId/watch (SSE) · GET /projects/:pid/tree · POST /projects/:pid/questions · PATCH/DELETE /questions/:id · POST /questions/:id/move {dir} · /questions/:id/run {conversationId, nodeId} · /questions/:id/suggest {modelRef} · POST /projects/:pid/report {modelRef, title}
  openai            GET /info · GET /clients · POST /clients {name, projectId?} → {client, key} · PATCH/DELETE /clients/:id
  notebook          GET /outputs/:documentId · PUT /outputs/:documentId/:versionId
  knowledge-graph   GET / · GET /files · GET /models · POST /run {fileIds, model?, maxMinutes?} · GET /updates · POST /update {model?, includeNew?, all?} · POST /stop · DELETE /files/:id · POST /clear · GET/POST /graphs, PATCH/DELETE /graphs/:id, POST /graphs/:id/snapshots · POST /ontologies, POST /ontology · POST /vault/read, /vault/propose, /vault/write (all with ?graph=&snapshot=) · GET/PUT /projects/:pid/basis · POST /basis/preview {question, projectId?, selection?}
                    GET /entities?q=&type= · GET /entities/:id · GET /merges · POST /merges/:id {decision} · GET/PUT /schema
                    POST /documents {kind: glossary|taxonomy|graph, types?, around?} · GET /export?format=ttl|jsonld|csv|graphml

outside /api (other apps, their own key; M26):
  /v1               GET /models · POST /chat/completions (OpenAI's format; SSE with stream: true)

projects            GET/POST · GET/PATCH/DELETE :id · POST :id/modules · DELETE :id/modules/:file
project docs        GET/POST /projects/:id/docs · PATCH/DELETE /projects/:id/docs/:file
documents           POST · GET/PATCH/DELETE :id · GET :id/versions/:vid · PUT :id/content · POST :id/restore
                    POST :id/save-to-project · GET :id/export?format=md|html|pdf|docx
files (editor)      GET/PUT /files/raw?path= · GET /files/versions[/:id]   (path-restricted to ~/.myllama)

uploads             POST (multipart) · GET :sha · :sha/text · :sha/raw · GET /worker
library             GET status · files[/:id[/text]] · POST query · reindex · files/:id/reveal · PUT roots · embed-model
tools               GET /tools · PUT /tools/:name/policy
skills              GET · POST · GET :name · PUT :name/enabled · GET /skills/claude · POST /skills/import · /skills/reload
mcp                 GET · POST reload · servers · PUT :name/enabled · POST :name/restart
pseudonyms          GET · POST · PATCH · DELETE?name= · POST import · suggest (local model) · preview · PUT patterns

settings            GET · PATCH :file · GET/PUT :file/raw
providers           PUT/DELETE :id/key · POST :id/test
search              POST test · PUT/DELETE keys/:name
ollama              GET models · ps · show · pulls · POST pull · unload · DELETE models/:name · pulls/:id
stats               GET overview · conversations/:id · export?format=csv|json · GET/PUT budgets
```

Security: the server listens on `127.0.0.1` only and rejects any request whose `Host` or `Origin`
isn't loopback (DNS rebinding, other sites' pages). `/api` also needs the **launch token** (M26,
`launchToken.ts`): a token kept in `~/.myllama/data/launch-token` (mode 600) until renewed; opening
`http://localhost:<port>/?token=…` makes the page call `POST /api/session`, which sets an HttpOnly,
SameSite=Strict cookie named after the server's port for a year. The server opens that link in the
default browser when it starts (`openOnStart`: not over SSH, not while a signed-in tab was used in the
last ten minutes, once per dev watcher; `server.openBrowser`, `MYLLAMA_OPEN_BROWSER=off`). Without the
cookie `/api` answers 401 (`code: launch_token`) and the page shows **Sign in**, which calls
`POST /api/session/open`: the server opens the link again, on one of the UI's own ports only, and the
page reloads once its browser is signed in. The link is also printed at start, and by `just open`.
`config.yaml security.launchToken: false` (or `MYLLAMA_LAUNCH_TOKEN=off`) turns it off. The
OpenAI-compatible `/v1` sits outside it and checks its own per-app keys. Keys never reach the browser
after being saved.
