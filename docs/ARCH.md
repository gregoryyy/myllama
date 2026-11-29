# ARCH: how myllama is built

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
    Jobs[Jobs: deep research, library indexing]
    Cfg[Config service: file watcher + schema]
  end

  subgraph Providers
    Ollama[(Ollama :11434)]
    Anth[Anthropic Messages API]
    OAI[OpenAI Responses / Chat API]
    Mis[Mistral API]
    CC[Claude Code via Agent SDK]
    Cx[Codex via Codex SDK]
    Vb[Mistral Vibe CLI]
  end

  subgraph Py["py-worker (Python, optional)"]
    Extract[Extraction: PDF / Office / HTML / OCR]
  end

  DB[(SQLite: myllama.db\n+ FTS5 + sqlite-vec)]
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
```

### 1.1 Stack

| Layer | Choice | Why |
|---|---|---|
| Monorepo | pnpm workspaces (no task runner needed); TypeScript 7, Vitest | shared types between UI and server |
| UI | React 19, Vite, Tailwind v4 (+ typography), TanStack Query; hand-written components (shadcn/ui and a state library only if needed later) | fast, conventional |
| Markdown rendering | `react-markdown` + remark-gfm + remark-math/rehype-katex + Shiki + Mermaid, `rehype-sanitize` | code, math, tables, diagrams; safe by default (DESIGN.md §4.6) |
| Markdown editor | CodeMirror 6 (`@codemirror/lang-markdown`, YAML frontmatter, search, optional vim keys) + live preview with the shared renderer | light, fast, plain-text source of truth (DESIGN.md §7.1) |
| Charts (stats) | hand-written SVG charts with a validated colour palette (no chart library) | token/cost charts (DESIGN.md §6.6) |
| Document export | Pandoc (if installed) for DOCX/PDF; built-in HTML and Markdown export | DESIGN.md §7.2 |
| Server | Node 24+ + Hono, run with `tsx`; zod for all I/O | small, typed, SSE-friendly |
| DB | SQLite via Node's built-in `node:sqlite` (no native build), plain SQL with `PRAGMA user_version` migrations; FTS5 for keyword search; `sqlite-vec` (loaded as an extension) for vectors | one file, no daemon, hybrid search in one query |
| Python worker | FastAPI on a Unix socket, managed by the server; `uv` for env | best document extraction libs are Python |
| Extraction libs | `pymupdf4llm` (PDF text and tables), `markitdown` (Office), `ocrmac` (Apple Vision OCR for scans); web pages are read by the server's own HTML-to-text | quality first, fast fallback second |
| Embeddings | Ollama `/api/embed` (e.g. `qwen3-embedding:0.6b`; the first installed embedding model by default) | offline by default |
| Provider SDKs | `@anthropic-ai/sdk`, `openai`, `@mistralai/mistralai` (APIs); `@anthropic-ai/claude-agent-sdk` (Claude subscription), `@openai/codex-sdk` (Codex); the `vibe` CLI run headless (Mistral subscription) | DESIGN.md §3 |
| MCP | `@modelcontextprotocol/sdk` (MCP client and the host-tool servers) | DESIGN.md §5.5 |
| Packaging | `pnpm dev` (server + Vite) or `pnpm start` (build, then the server serves the UI); a `myllama` CLI and a Tauri shell are not built | the browser is the app first |

The Python worker is **optional**: without it, extraction falls back to TypeScript (`pdfjs-dist`,
`mammoth`, `@mozilla/readability`) with lower quality on tables and scans. The server detects the
worker at startup and shows its status in Settings.

### 1.2 Repo layout (`myllama/`)

```
myllama/
  apps/
    backend/             # Hono server: features/, routes/, chat/ (the streamed reply, the round loop), context
                         # assembly, settings, projects, skills, MCP and the wiring (kernel/feature.ts)
    frontend/            # React UI: components/{chat,canvas,settings,pages,voice,ui}, hooks/ (the chat
                         # view's state), voice/ (speech), api.ts, router.ts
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
  services/
    py-worker/           # FastAPI extraction service (uv project): extraction, OCR, GLiNER, Kokoro
    searxng/             # optional local SearXNG (Docker)
  config.example/        # sample ~/.myllama files
  docs/                  # IDEA, ARCH (this file), DESIGN, ROAD, GAPS, RELEASE, user-guide, code-metrics, images/
  README.md
```

*As built (v0.5.0):* the server's modules moved into packages (§2). A package exports its modules
by path (`@myllama/privacy/pseudonyms`), depends only on `core`, `common` and packages below it, and
never on `apps/backend`; there are no import cycles (`pnpm metrics` checks). `kernel/feature.ts`, the
contract that wires every backend class together, stays in the backend; so does context assembly,
which needs the app's settings, projects, project documents, skills and providers (GAPS.md G19). The
library, uploads and the worker client take their settings and providers through small interfaces
(`LibraryConfig`, `LibraryProviders`). Since v0.5.1: `stats` and `documents` packages, route files in
`apps/backend/src/routes/`, the frontend in feature folders, and `core` split by domain. Packages keep their own
unit tests; tests that need backend modules stay in `apps/backend`.

### 1.3 Code map (backend and its packages)

| Area | Files |
|---|---|
| Chat | `chat/handlers.ts` (endpoints), `chat/reply.ts` (one streamed reply: context and compaction, research, search first, the model's rounds), `chat/toolRunner.ts` (tools for the turn, running a call, an agent's rows and approvals), `chat/presearch.ts`, `chat/skillRequests.ts`, `chat/models.ts`, `chat/http.ts` |
| Context | `context.ts` (assembly, meter, calibration), `compaction.ts` + `compactRoutes.ts` |
| Providers | `providers.ts` (config → adapters, billing), `packages/providers`: `ollama.ts`, `anthropic.ts`, `openai.ts`, `mistral.ts`, `claudeCode.ts`, `codex.ts`, `vibe.ts`, `hostMcp.ts` (myllama's tools for agents) |
| Tools | `@myllama/tools/tools` (built-ins, approvals), `mcp.ts` + `mcpRoutes.ts`, `skills.ts` + `skillRoutes.ts`, `agentRoutes.ts` |
| Documents | `@myllama/documents` (`documents`, `canvasWriter` + `docstream`: the `<document>`/`<edit>` convention), `routes/documentRoutes.ts`, `projectDocs.ts`, `files.ts` (in-app file editor) |
| Knowledge | `@myllama/retrieval`: `uploads` + `worker` (extraction), `library` + `chunk` (index, hybrid search), `search.ts` + `@myllama/research/pages` (web), `@myllama/research/citationCheck` |
| Research | `@myllama/research/research` (the runner), `researchJobs.ts` (background jobs, checkpoints), `researchRoutes.ts` |
| Privacy | `@myllama/privacy`: `pseudonyms` (names, the replace/restore map, the model-call wrapper), `masking` (patterns), `nameFinder` (M13), `pseudonymRoutes.ts` |
| Data and settings | `@myllama/store/db` (store, migrations), `config.ts` (schema, YAML files), `secrets.ts`, `@myllama/stats` (`stats`, `pricing`, `usage`), `@myllama/kernel/events` (SSE to all windows) |
| Shared helpers | `@myllama/common`: `jsonReply` (JSON in model replies), `yamlFile` (edit YAML keeping comments, watch a file), `paths`, `atomicWrite`, `glob`, `plainText`; `security.ts` (loopback only) |
| Kernel (M20) | `kernel/feature.ts` (the `Feature` contract, the `Kernel`, the loader), `@myllama/kernel/hooks` (the hook bus), `@myllama/kernel/services` (local services, `/api/services`) |
| Agents (M22) | `@myllama/agents`: `workspace` (workspace tools), `guardrails` (folder, commands, hosts, budget, `/goal`), `workflows` + `ReplyTurn.runWorkflow`, `chat/subchat.ts` (`delegate_each`) |
| Context (M21) | `@myllama/tools/retrieval` (handles, outline, read tools), `@myllama/retrieval/scratch` (per-chat store), `chat/subchat.ts` (delegate), `compaction.ts` (`keptFrom`, `keptBlock`) |
| Rules and APIs (M18) | `@myllama/agents/rules` (rule files, matching, commands) + `features/rules.ts` (the hooks), `@myllama/agents/apis` (OpenAPI → tools) + `features/apis.ts` |
| Voice (DESIGN.md §4.7, M24) | `voice.ts` (whisper.cpp with Silero VAD, Kokoro status and `POST /api/voice/speak`), worker `tts.py` (Kokoro); web: `listen.ts` (speech detection, WAV), `speech.ts` (the sentence reader, system voices and Kokoro, echo check), `hooks/useConversation.ts`, `TalkMode.tsx` |
| Features (M20) | `features/index.ts` (the list, in start order), `chat.ts`, `rules.ts`, `apis.ts`, `library.ts`, `memory.ts`, `privacy.ts`, `research.ts`, `tools.ts` (skills, MCP), `simple.ts` (settings and files, projects, canvas, stats, uploads and the worker, stars, chat search, voice, Ollama, agents), `notes.ts` (highlights, notes, tags, Markdown export; M23) |

`index.ts` builds the kernel (settings, store, providers, projects, documents, stats, the worker,
uploads, the hook bus, the service registry) and loads the features (§2). The web app mirrors the split: `ChatView.tsx`
composes hooks (`useChatStream`, `useModelChoice`, `useToolChoices`, `useChatSettings`, `useCanvas`,
`useMessageActions`), and small shared pieces live in `components/ui.tsx` and `hooks/useDismiss.ts`.

---

## 2. Structure: a modular monolith

Decided 2026-11-28, before the milestones below add many more features. myllama stays **one server
process** (one user, one machine, one SQLite file: separate services would add network hops and
split state for nothing), but its features become **modules** that plug in through one contract and
one set of hooks. Heavy or foreign-language work runs in **supervised local services**, and outside
code comes in through **open interfaces** only.

| Layer | What | Today | After M20 |
|---|---|---|---|
| Feature modules | A feature declares what it adds: routes, its config.yaml section (schema), migrations, built-in tools, context parts, events, UI slots | `index.ts` (~360 lines) wires every feature by hand; 80 files in one folder | `apps/backend/src/features/<name>/` with a `Feature` object each; `index.ts` loads the list; a feature can be turned off |
| Hook bus | `before_send`, `assemble_context`, `before_tool`, `after_tool`, `after_answer`, `before_compact` | Each feature hooks in its own way (masking wraps the provider, memory is a context part, the library is a tool) | Masking, name detection, memory, the library and the context engine use the bus; M18's user rules and M22's guardrails run on it too |
| Local services | Processes myllama starts and watches: health, capabilities, install on demand, restart | The Python worker (extraction, OCR, GLiNER), whisper.cpp, Ollama, the agent CLIs, MCP servers, each started its own way | One `Service` contract and a Services view in Settings; split the Python worker only when dependencies clash |
| Outside code | MCP (tools, then resources and prompts), OpenAPI tools (M18), skills | MCP tools, skills | Same, wider. No third-party code inside the server: that needs a stable API and isolation |

The `Feature` contract (sketch):

```ts
interface Feature {
  id: string;                                 // "memory", "voice", "names"…
  config?: ZodObject;                         // its config.yaml section
  migrations?: string[];                      // its own, numbered within the feature
  routes?(app: Hono, ctx: Ctx): void;
  tools?(ctx: Ctx, chat: ChatScope): ToolDef[];
  context?(ctx: Ctx, chat: ChatScope): ContextPart[];
  hooks?: Partial<Record<HookName, Hook>>;   // ordered by priority; a hook can change, block or note
  services?: ServiceSpec[];                   // processes it needs
}
```

---

## 3. Configuration

### 3.1 `~/.myllama/` layout

```
~/.myllama/
  config.yaml          # general: UI, defaults, library roots, search backend, compaction, server port
  providers.yaml       # endpoints and enable flags (no secrets)
  models.yaml          # model aliases, favorites, per-model overrides (num_ctx, pricing, effort levels)
  mcp.yaml             # MCP servers (Claude Desktop-compatible shape)
  pseudonyms.yaml      # names and masking patterns for online models (DESIGN.md §5.5a)
  secrets.env          # fallback secret store (chmod 600) — only if Keychain unavailable
  AGENTS.md            # global system prompt
  projects/<slug>/...  # see DESIGN.md §6.3 (project.yaml, AGENTS.md, prompts/, docs/, skills/)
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
- `config.example/` in the repo mirrors the layout with commented defaults. *As built:* every file is
  optional and created when first edited in the app; there is no `myllama init`.

---

## 4. Server API

As built (Hono, all under `/api`, JSON unless noted; SSE streams carry `ServerChatEvent`s):

```
info, models, events (SSE: config, files, documents, research, MCP, skills, pseudonyms → all windows)

conversations       GET list · GET/PATCH/DELETE :id · GET :id/documents · GET :id/usage · POST :id/compact
messages            POST /messages (SSE) · POST /nodes/:id/edit (SSE) · /retry (SSE) · /branch · /check-citations
starred             PUT /nodes/:id/star · GET /starred
steer               POST /nodes/:id/steer   (a running answer or research job; 409 when it isn't running)
search              GET /chats/search?q=    (chats whose messages, title, highlights and notes contain every word; chat tags)
annotations         GET /annotations?conversationId=&tag= · POST · PATCH/DELETE :id · GET /tags   (M23)
export              GET /conversations/:id/export (Markdown with highlights) · GET /notes/export?tag=   (M23)
memory              GET /memory?projectId= · POST /memory {text, projectId?}
voice               GET /voice (dictation, Silero VAD, Kokoro and its voices) · POST /voice/transcribe (multipart audio → {text, model, ms}) · POST /voice/speak {text, voice, speed} → audio/wav (M24)
rules               GET /rules   (the rules, problems in the files, recent firings)
apis                GET /apis · POST /apis · PUT /apis/:name/operations · PUT /apis/:name/enabled · POST /apis/:name/reload · DELETE /apis/:name
services            GET /services · POST /services/:id/restart   (local services, M20)
keep                PUT /nodes/:id/keep {kept}   (kept word for word through compaction, M21)
workflows           GET /workflows?projectId=
workspace           GET /conversations/:id/workspace/files · …/file?path= · POST …/run {command}   (M22)
features            GET /features   (each feature: on/off, optional, its hooks, tools and services)
                    POST /tool-approvals/:id · POST /context (meter and "View context")
research            GET :nodeId · POST :nodeId/stop · :nodeId/resume (SSE) · :nodeId/watch (SSE)
agent               POST /agent/folder · /agent/choose (macOS dialog) · GET /agent/recent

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
isn't loopback (DNS rebinding, other sites' pages). *As built:* there is no per-launch token, since
there is no CLI that opens the browser; keys never reach the browser after being saved.
