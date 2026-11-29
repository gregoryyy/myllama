# myllama — Design

A local, single-user chat app that keeps the clean feel of the Ollama chat window and adds
multi-provider endpoints, a full chat UX, tools (files, web, deep research, RAG) and explicit
context management. Everything runs on `localhost`; state lives in `~/.myllama/`.

Status: implemented, revised 2026-11-29. All milestones (M1–M12, §10) are built, plus privacy
(pseudonymization and masking, §5.5a), Mistral (API and Vibe subscription, §3.4a, §3.5) and the
changes listed after M12 (§10), such as per-chat library, answer details and starred answers.
Built since: M13 (name detection for masking), M18 (rules and API tools), M20 (the modular core,
§10.2), M21 (the context engine), M22 (agents: workspace, sub-agents, workflows, goals,
guardrails), M23 (highlights, notes and tags) and M24 (conversation mode). Planned: M14–M17, M19
(§10.1) and M25–M27 (§10.3). The sections describe the design; *As built* notes record where the implementation chose differently or
went further. For users: the [User Guide](user-guide.md) describes what the app does and how it works; the
[README](../README.md) covers setup and reference.

---

## 1. Goals and non-goals

**Goals**

- One chat window for local Ollama models, Anthropic and OpenAI API models, and your Claude Code /
  Codex subscriptions on this machine.
- Every message is editable, copyable, retryable and branchable; the conversation is a tree, not a list.
- You always see what is in the context window and why (system prompt, project modules, skills,
  files, RAG hits, history) and how many tokens each part costs.
- Generated documents open in a canvas where you and the model edit them together, and can be
  kept as project documents; every markdown file the app uses has a built-in editor.
- Token use and cost are recorded for every call and shown per message, per chat and over time.
- Settings are editable both in the UI and as plain files in `~/.myllama/`, and the two stay in sync.
- Works fully offline with Ollama (local embeddings, local extraction, optional local search via SearXNG).

**Non-goals (v1)**

- Multi-user / auth / remote hosting. The server binds to `127.0.0.1` only.
- Mobile UI, voice mode, image generation.
- Forking the Ollama Go app. myllama is a standalone TypeScript app that reproduces the Ollama chat
  look (single column, model picker in the composer, minimal chrome) and talks to Ollama over its HTTP API.
  Ollama is MIT-licensed, so borrowing UI ideas or assets later is possible, but we do not depend on its internals.

---

## 2. Architecture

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

### 2.1 Stack

| Layer | Choice | Why |
|---|---|---|
| Monorepo | pnpm workspaces (no task runner needed); TypeScript 7, Vitest | shared types between UI and server |
| UI | React 19, Vite, Tailwind v4 (+ typography), TanStack Query; hand-written components (shadcn/ui and a state library only if needed later) | fast, conventional |
| Markdown rendering | `react-markdown` + remark-gfm + remark-math/rehype-katex + Shiki + Mermaid, `rehype-sanitize` | code, math, tables, diagrams; safe by default (§4.6) |
| Markdown editor | CodeMirror 6 (`@codemirror/lang-markdown`, YAML frontmatter, search, optional vim keys) + live preview with the shared renderer | light, fast, plain-text source of truth (§7.1) |
| Charts (stats) | hand-written SVG charts with a validated colour palette (no chart library) | token/cost charts (§6.6) |
| Document export | Pandoc (if installed) for DOCX/PDF; built-in HTML and Markdown export | §7.2 |
| Server | Node 24+ + Hono, run with `tsx`; zod for all I/O | small, typed, SSE-friendly |
| DB | SQLite via Node's built-in `node:sqlite` (no native build), plain SQL with `PRAGMA user_version` migrations; FTS5 for keyword search; `sqlite-vec` (loaded as an extension) for vectors | one file, no daemon, hybrid search in one query |
| Python worker | FastAPI on a Unix socket, managed by the server; `uv` for env | best document extraction libs are Python |
| Extraction libs | `pymupdf4llm` (PDF text and tables), `markitdown` (Office), `ocrmac` (Apple Vision OCR for scans); web pages are read by the server's own HTML-to-text | quality first, fast fallback second |
| Embeddings | Ollama `/api/embed` (e.g. `qwen3-embedding:0.6b`; the first installed embedding model by default) | offline by default |
| Provider SDKs | `@anthropic-ai/sdk`, `openai`, `@mistralai/mistralai` (APIs); `@anthropic-ai/claude-agent-sdk` (Claude subscription), `@openai/codex-sdk` (Codex); the `vibe` CLI run headless (Mistral subscription) | §3 |
| MCP | `@modelcontextprotocol/sdk` (MCP client and the host-tool servers) | §5.5 |
| Packaging | `pnpm dev` (server + Vite) or `pnpm start` (build, then the server serves the UI); a `myllama` CLI and a Tauri shell are not built | the browser is the app first |

The Python worker is **optional**: without it, extraction falls back to TypeScript (`pdfjs-dist`,
`mammoth`, `@mozilla/readability`) with lower quality on tables and scans. The server detects the
worker at startup and shows its status in Settings.

### 2.2 Repo layout (`myllama/`)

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
  docs/                  # DESIGN.md (this file), RELEASE.md, GAPS.md, user-guide.md, code-metrics.md, images/
  README.md
```

*As built (v0.5.0):* the server's modules moved into packages (§10.2). A package exports its modules
by path (`@myllama/privacy/pseudonyms`), depends only on `core`, `common` and packages below it, and
never on `apps/backend`; there are no import cycles (`pnpm metrics` checks). `kernel/feature.ts`, the
contract that wires every backend class together, stays in the backend; so does context assembly,
which needs the app's settings, projects, project documents, skills and providers (GAPS.md G19). The
library, uploads and the worker client take their settings and providers through small interfaces
(`LibraryConfig`, `LibraryProviders`). Since v0.5.1: `stats` and `documents` packages, route files in
`apps/backend/src/routes/`, the frontend in feature folders, and `core` split by domain. Packages keep their own
unit tests; tests that need backend modules stay in `apps/backend`.

### 2.3 Code map (backend and its packages)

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
| Voice (§4.7, M24) | `voice.ts` (whisper.cpp with Silero VAD, Kokoro status and `POST /api/voice/speak`), worker `tts.py` (Kokoro); web: `listen.ts` (speech detection, WAV), `speech.ts` (the sentence reader, system voices and Kokoro, echo check), `hooks/useConversation.ts`, `TalkMode.tsx` |
| Features (M20) | `features/index.ts` (the list, in start order), `chat.ts`, `rules.ts`, `apis.ts`, `library.ts`, `memory.ts`, `privacy.ts`, `research.ts`, `tools.ts` (skills, MCP), `simple.ts` (settings and files, projects, canvas, stats, uploads and the worker, stars, chat search, voice, Ollama, agents), `notes.ts` (highlights, notes, tags, Markdown export; M23) |

`index.ts` builds the kernel (settings, store, providers, projects, documents, stats, the worker,
uploads, the hook bus, the service registry) and loads the features (§10.2). The web app mirrors the split: `ChatView.tsx`
composes hooks (`useChatStream`, `useModelChoice`, `useToolChoices`, `useChatSettings`, `useCanvas`,
`useMessageActions`), and small shared pieces live in `components/ui.tsx` and `hooks/useDismiss.ts`.

---

## 3. Endpoints (providers)

### 3.1 Unified provider interface

All providers implement one interface and emit one normalized event stream, so the UI and the tool
loop never branch on provider.

```ts
interface Provider {
  id: string;                                   // "ollama", "anthropic", "openai", "claude-code", "codex"
  listModels(): Promise<ModelInfo[]>;           // live discovery, merged with models.yaml overrides
  chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent>;
  countTokens?(req: ChatRequest): Promise<number>;   // exact count where the provider offers one
  manage?: ModelManagement;                     // only Ollama
}

type ChatEvent =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }           // summarized reasoning where available
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; output: unknown; isError?: boolean }
  | { type: "citation"; source: SourceRef }
  | { type: "usage"; input: number; output: number; cacheRead?: number; reasoning?: number }
  | { type: "done"; stopReason: "end" | "max_tokens" | "tool_use" | "refusal" | "aborted" | "error"; error?: string };

interface ModelInfo {
  ref: string;                 // "ollama:qwen3:32b", "anthropic:claude-opus-5-5", "codex:gpt-5-codex"
  provider: string; displayName: string;
  contextWindow: number; maxOutput?: number;
  capabilities: { vision: boolean; tools: boolean; thinking: boolean; effortLevels: Effort[];
                  documents: boolean; nativeWebSearch: boolean };
  pricing?: { inputPerMTok: number; outputPerMTok: number };   // for cost display; user-editable
}
```

Model references are `provider:model` strings everywhere (config files, UI, slash commands).

### 3.2 Ollama (local)

Talks to `OLLAMA_HOST` (default `http://127.0.0.1:11434`) using the native API, not the OpenAI shim,
so thinking, tool calls, `keep_alive` and capabilities are all available.

| Feature | Ollama API |
|---|---|
| Chat, streaming, tools, images | `POST /api/chat` (`tools`, `images`, `think`, `options.num_ctx`, `keep_alive`) |
| List installed models + capabilities | `GET /api/tags` (returns `capabilities`, e.g. `completion`, `vision`, `tools`, `thinking`) |
| Model details (context length, template, params, license) | `POST /api/show` |
| Running models, VRAM, expiry | `GET /api/ps` |
| Pull with progress | `POST /api/pull` (streamed status → progress bar) |
| Delete / copy / create from Modelfile / push | `DELETE /api/delete`, `POST /api/copy`, `POST /api/create`, `POST /api/push` |
| Unload a model | `POST /api/chat` with empty messages and `keep_alive: 0` |
| Embeddings | `POST /api/embed` |
| Version | `GET /api/version` |

**Model management UI** (Settings → Models → Ollama): table of installed models (size, quant,
family, capabilities, last modified), running models with memory and an Unload button, Pull dialog
with a search box and streamed progress, Delete with confirm, Duplicate/Rename (copy + delete),
"Create variant" (Modelfile editor that preloads `/api/show` output, for e.g. a larger `num_ctx`
or a custom system prompt). Per-model defaults (num_ctx, temperature, keep_alive) live in `models.yaml`.

*As built (M7):* the UI is Settings → Local models. Ollama 0.40 accepts only the structured
`/api/create` body (`from`, `parameters`, `system`, `template`, `messages`), so the variant editor's
Modelfile text is parsed on the server. Pulls are server-side jobs with progress over the live
events stream (they survive closing the page and can be cancelled). Load is an empty
`/api/generate`, Unload the same with `keep_alive: 0`. The pull dialog has no library search
(no public API); push is not built.

Context window: Ollama's default `num_ctx` is often smaller than the model's trained maximum. The
adapter reads the maximum from `/api/show` (`model_info.*.context_length`), sends `options.num_ctx`
from the model's settings, and the context meter uses the `num_ctx` actually sent — otherwise the
meter lies and Ollama silently truncates.

### 3.3 Anthropic API

Official `@anthropic-ai/sdk`, Messages API, streaming always.

- Models: `GET /v1/models` (gives `max_input_tokens`, `max_tokens`, capabilities); default model
  `claude-opus-5-5`.
- Thinking: `thinking: {type: "adaptive", display: "summarized"}` so reasoning streams visibly;
  effort via `output_config.effort` (`low|medium|high|xhigh|max`). Note Opus 5.5 defaults to
  `medium`, so always send the selected effort explicitly.
- Web search: native server tool `web_search_20260209` (+ `web_fetch_20260209`) when the selected
  model supports it; citations map to `citation` events.
- Documents: PDFs sent as `document` blocks (or via the Files API for reuse across turns).
- Token counting: `POST /v1/messages/count_tokens` for an exact pre-send number.
- Prompt caching: `cache_control` on the stable prefix (system + project modules + skills index),
  so long project prompts are cheap on every turn.
- Handle `stop_reason: "refusal"` (show it in the bubble, offer retry on another model) and enable
  server-side `fallbacks: "default"` with a toggle in Settings.

### 3.4 OpenAI API

Official `openai` SDK, Responses API, streaming.

- Models: `GET /v1/models`, merged with `models.yaml` for context windows and pricing (the list
  endpoint does not return them).
- Reasoning effort: `reasoning.effort`; reasoning summaries shown as thinking.
- Web search: built-in `web_search` tool where available; otherwise myllama's own search tool.
- Files: `input_file` / `input_image` content parts.
- Also usable for **any OpenAI-compatible server** (LM Studio, vLLM, OpenRouter, llama.cpp) by
  adding another `openai`-type provider with a different `baseUrl` (Chat Completions mode).

### 3.4a Mistral API (added after M12)

Official `@mistralai/mistralai` SDK, Chat Completions, streaming (`mistral.ts`; provider type
`mistral`, key `${keychain:mistral}`, optional `baseUrl` such as `https://api.eu.mistral.ai`).

- Models: `GET /v1/models` reports chat, function calling, vision, reasoning and the context length.
  It lists each alias of a model as its own entry; `foldMistralModels` folds them into one model,
  named by its `-latest` alias, and drops non-chat and deprecated models.
- Reasoning: `reasoning_effort` (Off → `none`, Low/Medium/High as named, Max → `high`); the thinking
  streams as `thinking` content chunks. A model that rejects the field (400/422) is asked again
  without it, and remembered.
- Tools (`tools`, `tool_choice`), images (`image_url` data URLs), usage from the final chunk.
- No built-in prices (published prices differed between sources when this was built); models.yaml
  `pricing:` prices any model for Stats.
- Tested against a fake server (request shape, thinking/tool-call streaming, alias folding, the
  effort retry, a rejected key); not yet against the live API.

### 3.5 Subscriptions: Claude Code, Codex and Mistral Vibe on this machine

These reuse the user's own logged-in CLI, so usage counts against their subscription instead of
API billing. They are **agents**, not plain completion endpoints, which changes a few things.

| | Claude Code | Codex |
|---|---|---|
| Integration | `@anthropic-ai/claude-agent-sdk` (`query()`), which drives the local `claude` binary and uses its login | `@openai/codex-sdk` (threads over the local `codex` binary); fallback `codex exec --json` |
| Detection | `claude` on PATH + logged in (`claude` status check) | `codex` on PATH + `codex login status` |
| Sessions | SDK session id stored on the conversation; resume per turn | Codex thread id stored on the conversation; resume per turn |
| Branch / retry / edit | fork the SDK session at that point where the SDK supports it; otherwise start a new session seeded with the transcript up to the branch point | new thread seeded with the transcript up to the branch point |
| Tools | **Chat mode** (default): built-in tools disabled, myllama tools exposed as an in-process MCP server. **Agent mode**: SDK's own tools (Read/Edit/Bash…) allowed, scoped to a chosen working directory, with myllama showing permission prompts | sandbox mode `read-only` in chat mode; `workspace-write` in agent mode |
| Context | the agent manages its own window; myllama shows usage from the SDK's reported usage and disables myllama-side compaction (the agent compacts itself) | same |
| AGENTS.md | passed as system prompt append; in agent mode the CLI also reads `CLAUDE.md` / `AGENTS.md` in the working directory natively | Codex reads `AGENTS.md` natively in the working directory |

*Mistral Vibe (added after M12, `vibe.ts`, provider type `vibe`):* the `vibe` CLI with the Mistral
account it is signed in with (Le Chat Pro/Team limits), run headless per answer:
`vibe --prompt-file … --output text --output-dir … --system-prompt-file …` in `~/.myllama/vibe` (chat)
or the agent's folder. `MISTRAL_API_KEY` is removed from its environment so it can't bill the API.

| | Mistral Vibe |
|---|---|
| Detection | `vibe` on PATH (`vibe --version`); sign-in can't be checked headless, so a signed-out run fails with a hint |
| Models | `default` (Vibe's own choice) plus aliases from providers.yaml `models:` (`--model`, only when a session starts); effort → `--thinking` |
| Sessions | the run's `export.json` gives `session_id`, usage, steps and the outcome; the next turn passes `--resume` while the answer is still the session's latest, else a new session seeded with the transcript (also when a resume fails before answering) |
| Tools | chat mode: `--disabled-tools '*'`, myllama's tools through the experimental agent socket (`--agent-socket`, a Unix socket myllama serves per run; `agent/initialize` declares them with `modelAccess: "direct"`, `tools/call` comes back to the host); agent mode: Vibe's own tools in the folder with `--approval-policy accept-edits` ("edits") or `ask` |
| Approvals | a headless run can't ask: calls needing approval are denied, and the export's "Tool call denied" warnings are added to the answer |
| Output | the reply arrives whole when the run ends (no token stream, no thinking, no per-call rows) |

Built from Vibe 3.1.5's documented programmatic mode; tested with a fake `vibe` and a socket client
acting as Vibe, not against an installed, signed-in Vibe yet.

Status on this machine (checked 2026-11-28): `ollama` 0.40.x, `claude` 2.1.x and `codex` 0.172 are
installed and logged in.

*As built (M11):* Claude Code chat mode offers myllama's tools as an in-process MCP server (`hostMcp.ts`,
an `McpServer` with raw JSON schemas); the agent's calls come back to `chat/toolRunner.ts`'s `runToolCall`, so policy,
approval and the answer's tool rows are the same as for other models. Agent mode is a per-conversation
`agent` column (`{ cwd, approvals }`, migration v11): Claude Code gets the `claude_code` tool preset and
system prompt (myllama's appended), `settingSources: ["project"]`, `permissionMode` `default` or
`acceptEdits`, and `canUseTool` asks myllama, which shows the call (diff or command) with Allow / Deny,
matched to the streamed `tool_use` by `toolUseID`. After M12 the agent's tool set was cut to
`Read`, `Edit`, `Write`, `Bash`, `Glob`, `Grep` (+ `WebSearch`/`WebFetch` with web search): measured
on Haiku, the first call's context went from 35.2k (the full `claude_code` preset) to 9.0k, keeping
Claude Code's own system prompt (a short custom prompt would save another 3k but lose its guidance). Its own tool calls are reported as `agent_tool`
events (started on `content_block_stop`, finished from the `tool_result`). Sessions carry the folder in
provider state and resume only in the same folder. Codex gets the same host tools: `codex exec` only
takes MCP servers by URL, so `serveHostTools` runs the host MCP server over streamable HTTP on
127.0.0.1 (random port, secret path, stateless) for the answer and passes it as
`mcp_servers.myllama` with `default_tools_approval_mode = "approve"` (Codex would otherwise ask, and
with `approvalPolicy: never` refuse); myllama's own policy approves each call. Codex's
`mcp_tool_call` items for that server aren't shown again. Codex uses `@openai/codex-sdk` with the installed
binary: models from `codex debug models`, `read-only` sandbox in chat mode, `workspace-write` (no
network, `approvalPolicy: never`) in agent mode, myllama's system prompt as `developer_instructions`.
`codex exec` has no approval callback and no token deltas, so Codex rows are reported after the fact
and messages arrive whole. Codex threads can't fork: provider state counts turns, and a thread is
resumed only while no other answer has continued it (`threadAdvanced`). Verified live: Claude agent
mode (read, approved write, declined `rm`, resume after a server restart) and Codex chat, follow-up,
retry and agent edits.

**Terms caveat:** driving your own subscription from a personal local tool is a different case from
shipping a product that offers others a claude.ai / ChatGPT login. Check the current Anthropic and
OpenAI consumer terms before relying on this; the providers are off by default and enabled per-user.

### 3.6 Effort / thinking mapping

The composer shows one effort control; each adapter maps it.

| myllama | Ollama (`think`) | Anthropic (`output_config.effort`) | OpenAI (`reasoning.effort`) | Mistral (`reasoning_effort`) | Claude Code / Codex | Vibe (`--thinking`) |
|---|---|---|---|---|---|---|
| Off | `false` | `low` (thinking can't be disabled on current Claude models) | `minimal`/`none` if supported | `none` | lowest supported | `off` |
| Low | `"low"` or `true` | `low` | `low` | `low` | low | `low` |
| Medium | `"medium"` or `true` | `medium` | `medium` | `medium` | medium | `medium` |
| High | `"high"` or `true` | `high` | `high` | `high` | high | `high` |
| Max | `"high"` / `true` | `xhigh` or `max` | `high` / `xhigh` if supported | `high` | highest supported | `max` |

Levels the selected model does not support are greyed out (from `capabilities.effortLevels`).
Ollama models that report `thinking` but not levels get a simple on/off switch.

---

## 4. Chat UX

### 4.1 Layout

Ollama-style single column, plus a collapsible left sidebar and an optional right "context" drawer.

```
┌ sidebar ───────┬──────────────── chat ──────────────────────┬ context drawer ┐
│ + New chat     │                                             │ ███████░░ 62%  │
│ Projects ▾     │  [user bubble]          ⧉ ✎                 │ system   1.2k  │
│  └ research    │                                             │ project  3.4k  │
│ Today          │  [assistant bubble]                         │ skills    .6k  │
│  chat A        │  ▸ Thinking (12s)                           │ files    18k   │
│  chat B        │  ▸ web_search "…"  3 results                │ RAG       4k   │
│ Library ●idx   │  text … [1][2]                              │ history  52k   │
│ Settings       │  ⧉ ↻ ⑂  ‹ 2/3 ›   opus-5-5 · 4.1k tok · $0.03 │ [Compact now]  │
│                ├─────────────────────────────────────────────┤                │
│                │ 📎 [file chips]                              │                │
│                │ Ask anything…                                │                │
│                │ [model ▾] [effort ▾] [tools ▾] [project ▾] ➤ │                │
└────────────────┴─────────────────────────────────────────────┴────────────────┘
```

When a document is open, the **canvas** (§7.2) takes the right-hand side (the chat narrows to a
column on the left), can be widened to a full-window overlay, or popped out into its own browser
window. The context drawer then moves to a tab inside the canvas header.

*As built:* the sidebar has New chat, Projects (each opens on its chats, §6.3), chats by date, and at
the bottom Starred (§4.4), Library, Skills, Stats and Settings. The chat header carries the chat's own
settings: Canvas documents, **Mask** (names / identifiers, §5.5a), **Agent** (folder, §3.5), System
prompt and Project. The context meter is a ring in the composer that opens the context panel.

### 4.2 User message actions

- **Copy** (raw markdown).
- **Edit** — opens inline editor; Save creates a *sibling* user node and regenerates from there.
  The old branch is kept; `‹ 1/2 ›` arrows switch between siblings.
- Per-message **model, effort, tools** chosen in the composer are stored on the node, so retries
  and branches reproduce the same settings unless changed.

### 4.3 Composer controls

- **Model selector** — grouped by provider, searchable, shows capability icons (vision, tools,
  thinking, context size) and favorites; unavailable providers greyed with reason. `Cmd+K` opens it.
- **Effort selector** — see §3.6.
- **Tools selector** — checkboxes: Web search, Deep research, Library (RAG, with folder scopes),
  Files, MCP servers (each), Skills. Remembered per project.
- **Project selector** — which project's prompt modules apply.
- **Attachments** — drag/drop, paste images, file picker (see §5.1).
- **Slash commands** — `/model`, `/effort`, `/tools`, `/project`, `/skill <name>`, `/compact [instructions]`,
  `/research <question>`, `/search`, `/lib <query>`, `/system` (edit chat-level system prompt), `/clear`.
- **@-mentions** — `@file`, `@library/<folder>`, `@skill` to pin specific context to this turn.

*As built:* the composer has the model picker (⌘K), effort, **Tools** (one menu with switches for Web
search with its "how", Library, Calculator and each MCP server, plus each tool's run / ask / off
policy; the button keeps its name and shows how many are on), **Research** and the context ring.
Web search, Calculator and MCP choices are remembered per browser; the Library switch is the chat's
setting with the project's default (§5.4). Project and system prompt moved to the chat header.
Slash commands built: `/skill <name>`, `/compact [focus]`, `/system [text]`, `/canvas [title]`.

*Queue and steer (added after M12):* while an answer runs, Enter queues the composer's text and ⌘↵
steers. The queue is per chat in the browser (`useMessageQueue`) and sends the next message when an
answer ends with `done` (not after a stop or an error). Steering posts to `POST /api/nodes/:id/steer`;
each running answer has an inbox (`chat/steering.ts`). `ReplyTurn` takes from it between tool rounds
(appended to the last tool result, which every API accepts) and when a round would end (the answer
continues with another round, agents resuming their own session from that round's provider state);
Claude Code takes it earlier through `PostToolUse` and `Stop` hooks (`additionalContext`). A taken
message becomes a `steer` part in the answer (and a `steered` event), stays in the history as a
bracketed note, and the note tells the model which documents this answer already wrote so it edits
them. Research jobs keep steering in `input.added` and use it in later steps and the report. Messages
the answer didn't take go to the front of the queue.
@-mentions exist for project documents (§7.3); `/model`, `/tools`, `/search`, `/lib` and the other
@-mentions are not built.

### 4.4 Assistant message actions

- **Copy** (markdown; also "copy as plain text" and per-code-block copy buttons).
- **Retry** — regenerates a sibling of this assistant node; dropdown "Retry with…" picks another
  model or effort. Siblings navigable with `‹ n/m ›`.
- **Branch** — creates a new conversation (sidebar entry, "branched from …" breadcrumb) whose
  history is the path up to and including this message. Shares the underlying nodes; no copy.
- Footer: model, tokens in/out, cost (if priced), latency, stop reason.
- Collapsible blocks for thinking, each tool call (input/output), and citations list.
- Stop button while streaming; partial output is kept with `stopReason: aborted`.
- **Open in canvas** — opens the whole answer (or one code block / section) as a document in the
  canvas (§7.2). **Save to project** — stores it as a project document (§7.3).
- **Compare** (added after M12) — the composer's Compare menu adds up to two models
  (`useCompare`, remembered per browser). A send then answers with the composer's model as usual;
  once its answer node exists, each other model answers as a retry of it (`POST /nodes/:id/retry`),
  streamed in parallel, so they are siblings in the tree. A message's siblings show in columns
  (`CompareGrid`); **Continue with this** switches the active leaf; when the comparison ends the
  composer model's answer stays active unless another was chosen. Any answer with versions can be
  shown side by side. Off with deep research and agent mode.
- **Voice** (added after M12) — dictation and read-aloud, see §4.7.
- **Star** — bookmarks the answer (`nodes.starred_at`, migration v18; `PUT /api/nodes/:id/star`). The
  sidebar's **Starred** page (`GET /api/starred`) lists starred answers, newest star first, with the
  question and the chat; opening one goes to `/c/:id?node=…`, which switches to the answer's branch,
  scrolls to it and highlights it. An answer whose chat was deleted while a branch still shows it is
  listed with that branch.

### 4.5 Conversation tree

```ts
// one table, adjacency list
MessageNode {
  id, conversationId, parentId | null,
  role: "user" | "assistant" | "tool" | "system" | "summary",
  content: ContentPart[],        // text, image, file ref, tool_call, tool_result, thinking, citation
  modelRef?, effort?, tools?: string[], projectId?,
  usage?, providerState?,        // e.g. Anthropic thinking/compaction blocks, SDK session id
  createdAt
}
Conversation { id, title, projectId?, activeLeafId, rootId, branchedFrom?: nodeId }
```

The active path is `activeLeafId` walked up via `parentId`. Edit/retry add siblings; branch creates a
new `Conversation` pointing at an existing node. Provider-specific blocks that must be replayed
unchanged (Anthropic thinking/compaction blocks) are kept verbatim in `providerState` and only
replayed to the same provider/model; switching model mid-chat sends the plain text history.

### 4.6 Markdown rendering

Answers are rendered as markdown while they stream, using one shared renderer
(`packages/markdown`) that the chat, the canvas preview and the editor preview all use, so a
document looks the same everywhere.

| Element | Implementation |
|---|---|
| CommonMark + GFM (tables, task lists, strikethrough, autolinks, footnotes) | `react-markdown` + `remark-gfm` |
| Code blocks | Shiki highlighting (lazy-loaded languages, theme follows light/dark), language label, Copy, Wrap toggle, "Open in canvas"; line numbers for blocks over 15 lines |
| Math | `remark-math` + `rehype-katex` for `$…$`, `$$…$$`, and `\(…\)` / `\[…\]` (normalized first, since models emit both) |
| Diagrams | ` ```mermaid ` rendered with Mermaid in a sandboxed container, with a "show source" toggle; render errors fall back to the code block |
| Citations | `[n]` markers become hover cards with title, URL/file + page, and the quoted snippet |
| Raw HTML | not rendered as HTML; `rehype-sanitize` with a strict allowlist. HTML documents are only previewed in the canvas's sandboxed iframe |
| Links | open in the system browser; local file links (`file://`, library paths) reveal in Finder |
| Images | markdown images from allowed sources only (uploaded files, data URLs); remote images are click-to-load to avoid tracking |

**Streaming behaviour.** Partial markdown is repaired before each render (close an open code fence,
emphasis or table row) so the bubble doesn't flicker between layouts. Rendering is split into
blocks and memoized per block: only the last, still-growing block re-renders on each delta, which
keeps long answers smooth. Mermaid and KaTeX render only once their block is complete.

**Toggles.** Per message: "Show raw" (plain markdown source). Global (Settings → Display): font size,
code theme, wrap code by default, render math on/off, render diagrams on/off.

---


### 4.7 Voice (added after M12)

*Dictation.* The composer's microphone (`DictateButton`, `useDictation`) records with
`MediaRecorder` (WebM/Opus; MP4 in Safari) and shows the time and a level ring; clicking again stops,
Escape discards. The recording goes to `POST /api/voice/transcribe` (multipart `audio`, 50 MB at
most). `voice.ts` writes it to a temporary folder, converts it with ffmpeg to 16 kHz mono WAV and runs
`whisper-cli -nt -np -sns` with the configured language; markers such as `[BLANK_AUDIO]` are removed.
Transcriptions run one at a time (whisper uses every core). The model is `voice.model` in config.yaml,
else the largest `ggml-*.bin` in `~/.myllama/models`, `~/.cache/whisper` or Homebrew's share folder
(VAD models skipped); `*.en` models force English. `GET /api/voice` says whether dictation can run
and, if not, what to install. The transcript is inserted into the composer and never sent by
itself, so masking, queueing and steering treat it like typed text. Nothing leaves the machine.

*Read aloud.* A speaker action on each answer (`speech.ts`) uses the Web Speech API. `speakable()`
drops code blocks, tables, math, URLs, citation markers and tags, and ends headings and list items
with a full stop; `chunks()` splits the text into pieces of about 220 characters (paragraphs, then
sentences, then clauses), so Stop is immediate and long answers aren't cut off. One answer speaks at
a time; leaving the chat stops it. The automatic voice is a local one (`localService`) in the
answer's language (guessed from common words for seven languages), preferring your region, then the
language's home region, then Premium/Enhanced voices, and never macOS's novelty voices. A specific
voice and the speed are kept per browser (Settings → Voice); online voices (Chrome's "Google …")
are listed apart and only used when picked, since they send the text out.

*Conversation mode (M24).* See M24's *As built* note (§10.3): speech detection in the browser,
answers read a sentence at a time while they stream (system voices or Kokoro in the Python worker),
talking over an answer steers it. Silero VAD in whisper-cli skips silence. *Not built:* cloud speech
APIs.

## 5. Additional functionality

### 5.1 File upload and extraction pipeline

```mermaid
flowchart LR
  U[Upload / paste / drop] --> S[Store blob\n~/.myllama/data/files/sha256]
  S --> D{Detect type}
  D -->|image| I[Resize ≤ provider limit] --> V{model has vision?}
  V -->|yes| Native[Send as image part]
  V -->|no| OCR[OCR / caption via local vision model]
  D -->|pdf| P{provider takes PDFs natively?}
  P -->|yes, and small| Native
  P -->|no / large| X[py-worker extract]
  D -->|docx pptx xlsx html md csv code| X
  D -->|audio| W[whisper.cpp transcript]
  X --> T[Markdown + tables + page map]
  T --> Z{fits budget?\n< inline limit}
  Z -->|yes| Inline[Inline into context\nas a file block]
  Z -->|no| Chunk[Chunk + embed into\nconversation-scoped index]
  Chunk --> R[Retrieved per turn like RAG]
```

- Content-addressed storage (sha256), so the same file is extracted once.
- Extraction output: markdown with page markers, extracted tables, metadata (title, pages, author),
  and an extraction-quality flag (text layer vs OCR).
- Inline limit is configurable (default: 25% of the model's context). Above it, the file becomes a
  conversation-scoped mini-index and the `file_search` tool is enabled automatically.
- The file chip shows type, pages, tokens and "inline" vs "indexed"; click opens the extracted text.

*As built (M8):* the worker is FastAPI over a Unix socket (`services/py-worker`, `uv run`), with
pymupdf4llm (PDF text + tables, page markers), markitdown (Office/HTML) and ocrmac (Apple Vision)
for pages without a text layer, rows grouped by position so tables stay readable. docling is not used
(heavy; pymupdf4llm handled the table tests). The fallback is pdfjs-dist / mammoth / HTML-to-text.
Uploads are keyed by sha256 in an `uploads` table; extraction runs in the background and the send
waits for it. Images are scaled down with macOS `sips` above 4.5 MB. Native PDF input to providers
isn't used: every PDF is extracted, so all models get the same text. Above the inline limit a file is
cut at a page boundary and `read_attachment` reads the rest (the index comes with M9). Audio is not
built.

### 5.2 Web search

- Native search when the model has it (Anthropic `web_search_20260209`, OpenAI `web_search`) and the
  user hasn't forced the local backend.
- Otherwise a myllama `web_search` + `web_fetch` tool pair with pluggable backends:
  SearXNG (local, default for offline-friendly setups), Brave Search, Tavily, Exa, Ollama web search.
  `web_fetch` uses `trafilatura` (py-worker) or Readability to return clean markdown.
- Results are cached (URL → content, 24h) and rendered as numbered citations.

*As built:* the backends are SearXNG, Brave, Tavily, DuckDuckGo and Wikipedia (no Exa or Ollama search).
`web_fetch` is the server's own HTML-to-text (`pages.ts`), locked down to public http(s) addresses with
size, time and redirect limits; there is no result cache.

### 5.3 Deep research

A background job, not one long completion.

1. **Clarify** (optional): the model asks up to 3 scoping questions; skippable.
2. **Plan**: the lead model writes a research plan (sub-questions, source types). Shown and editable.
3. **Gather**: for each sub-question, a worker (can be a cheaper or local model) runs a
   search → fetch → extract-notes loop with a per-worker budget (queries, pages, tokens). Workers
   run in parallel (configurable concurrency). Library (RAG) can be included as a source.
4. **Synthesize**: the lead model writes a report with inline citations from the notes, not the raw pages.
5. **Review** (optional): a pass that checks every claim has a citation and flags gaps.

UI: a research card in the chat with live progress (plan, sub-questions, sources found, tokens/cost
spent, Stop), and the final report as the assistant message with a sources list. Notes and sources
are saved under `~/.myllama/data/research/<id>/` so a follow-up turn can cite them without refetching.
Budgets (max sources, max cost, max minutes) are set per run and default from config.

*As built (M12):* `researchJobs.ts` runs each run as a job keyed by its answer node, apart from the
request that started it: the SSE stream (and `POST /api/research/:id/watch`) only follow it, and
`/stop` stops it. `research_jobs` (migration v12) stores the input and the runner's last checkpoint
(plan, per-step notes and sources, time, cost, tokens), written after the plan and every finished
sub-question; `/resume` continues from it, optionally with an edited plan (unchanged sub-questions
keep their notes), and jobs left running are resumed at startup. Plan review is
`research.reviewPlan` (a run pauses in `awaiting_plan`). The cost budget counts priced API calls
(`store.pricer`); at a limit the gathering is aborted, the rest is marked skipped and the report is
still written; a used-up Stats budget (total, this provider or this project) blocks the start and the
report. The report streams into a canvas document through `CanvasWriter` (a resumed run rewrites the
same document), with a Sources list appended; the chat text is its first paragraph. Research no
longer gets the canvas or skills instructions as its system prompt (only AGENTS.md, project and chat
prompts), and stray `<document>` tags are filtered. Not built: a separate worker model, clarifying
questions, the automatic review pass.

### 5.4 RAG over a shared library folder

- **Library roots** configured in `config.yaml` (e.g. `~/Library/CloudStorage/…/Library`,
  `~/Documents/papers`). Each root has include/exclude globs.
- **Indexer** (job queue): file watcher (`chokidar`) → hash check → extract (§5.1) →
  chunk (heading-aware, ~800 tokens, 15% overlap; tables kept whole) → embed (Ollama embed model) →
  store in `sqlite-vec` + FTS5 with metadata (path, title, page, heading path, mtime).
- **Retrieval**: hybrid — BM25 (FTS5) + vector similarity, fused with reciprocal rank fusion,
  optional reranker (local cross-encoder via py-worker, or a cheap LLM rerank). Top-k with a token budget.
- **Two modes**: automatic (retrieve on every turn when the Library tool is on, inject as a
  "Library context" block) or tool-based (`library_search(query, scope?)`, model decides). Tool-based is
  the default for models with good tool use; automatic for small local models.
- Citations link to the file and page; clicking opens the extracted text at that chunk or reveals
  the file in Finder.
- Library page in the UI: roots, index status (files, chunks, errors), reindex, test-query box that
  shows retrieved chunks and scores.
- Changing the embedding model triggers a full reindex (the index records which model built it).

*As built (M9):* the index is in `myllama.db` (`library_files`, `library_chunks`, FTS5
`library_fts`, sqlite-vec `library_vec` created with the model's dimensions; `library_meta` records
the model). Node's `fs.watch` (recursive) replaces chokidar. Extraction reuses the upload pipeline
and caches markdown by content hash. Chunks never span pages (unless a page is nearly empty), so
citations name one page. Queries get the embedding model's instruction prefix (qwen3-embedding,
nomic, embeddinggemma, mxbai). Retrieval is BM25 + cosine KNN, 40 each, fused with RRF (k = 60); no
reranker yet. Mode is chosen per model, not by setting: `library_search` for models that call tools,
injected passages ("Library context") for others. Library sources link to an in-app viewer
(`/library/f/<id>?page=N`) that scrolls to the page; Finder reveal is a button there.

*Composer (M9):* the Web, Library and Calculator switches share one Tools menu. Web search has one
switch and a "how" choice (provider's own search / model calls web tools / search first), limited to
what the selected model supports. *Revised:* the Library switch is the chat's setting
(`conversations.library`, migration v17; NULL takes `project.yaml` `library`, off outside projects),
decided on the server (`chatLibrary`, never with nothing indexed); the other switches stay per browser.

*Answer details:* each assistant node stores how it was made (`nodes.params`, migration v17,
`ReplyParams`): provider kind, effort, temperature, context window, max output, web search mode,
library, research, the tools offered, agent folder and approvals, and what was masked. Clicking an
answer's stats line shows them with its usage.

### 5.5 Tool runtime and MCP

- Built-in tools: `web_search`, `web_fetch`, `library_search`, `file_search`, `project_search`,
  `load_skill`, `read_attachment`, `create_document` / `update_document` / `save_to_project` (§7),
  `deep_research` (starts a job), `calculator`/`run_python` (sandboxed, off by default).
- MCP client: stdio and streamable-HTTP servers configured in `mcp.yaml`; their tools appear in the
  tools selector. Same format as Claude Desktop's `mcpServers` so configs can be copied over.
- The tool loop runs server-side for Ollama/OpenAI/Anthropic (client tools), with a max-iterations
  cap and per-tool approval policy: `auto`, `ask` (UI prompt), `deny`.

*As built (M8):* built-in tools are `web_search`, `web_fetch`, `read_attachment` and `calculator`
(a parser, not eval); policies live in `config.yaml` `tools:`. Adapters emit `tool_call` events and
the provider's raw assistant turn (Anthropic thinking blocks, OpenAI reasoning items with
`reasoning.encrypted_content`), which the loop sends back unchanged with the results. After 8 rounds
the model gets one more turn with `tool_choice: none` and must answer. `web_search` results are
numbered into the answer's sources, so citation chips work. Later turns see a one-line note per
call, not its result. Canvas documents still use the tag convention (§7.2); MCP, `run_python`,
`library_search` arrived with M9 and `load_skill` with M10; `project_search` is not built (project
documents are pinned or @-mentioned instead, §7.3).

*As built (M10):* `mcp.ts` uses `@modelcontextprotocol/sdk` (stdio and streamable HTTP). It reads
`~/.myllama/mcp.yaml` (Claude Desktop's `mcpServers` shape plus `enabled`, `policy`, `timeout`),
starts enabled servers at boot, diffs on every change of the file, and re-lists tools on
`tools/list_changed`. Tools are offered as `mcp__<server>__<tool>` (sanitized, at most 64 characters)
when the composer selects `mcp:<server>`; their policy defaults to the server's `policy` (`ask`).
Results are flattened to text (resources inline, images noted). Settings → MCP adds servers from a
pasted Claude Desktop config. `test-fixtures/mcp-test-server.mjs` is a small stdio server used by the
tests.

### 5.5a Pseudonymization (added after M12)

Names in `~/.myllama/pseudonyms.yaml` (name, aliases, kind, a stable placeholder such as `PERSON_1`)
are replaced before text goes to a non-local provider, in chats where `pseudonymize` is on
(`conversations.pseudonymize`, migration v14; NULL takes `project.yaml` `pseudonymize`). Identifiers
found by pattern have their own switch, `mask` (`conversations.mask`, migration v16, which copied
`pseudonymize` to keep existing chats as they were; `project.yaml` `mask`); `privacyParts` combines
the two and `Pseudonyms.nameMap(parts)` builds the map for names, patterns or both.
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
8k-character chunks, JSON reply, kept only when the name occurs in the text). Not covered: images,
and files an agent (Claude Code, Codex, Vibe) reads itself.

*Name detection (M13, as built).* With a `NameFinder` set, a names map can `prepare(messages)`:
`pseudonymizedChat` awaits it before every call, so the chat loop, deep research, compaction and the
claim check all get it. The finder cuts each message into ~4k-character pieces, skips pieces it has
seen (SHA-1, in memory), and runs the engine: GLiNER in the py-worker (`POST /ner`, labels person,
organization and optionally location, threshold 0.5; the `ner` extra is only installed when
`privacy.detectNames: worker`, and the worker restarts when that changes) or a local model with the
suggest prompt, hardened against instructions in the text (the text is framed as data, the reply
format comes after it). `auto` uses GLiNER when the worker has it, else the smallest local chat model
of 7–15B parameters (llama3.2:3b took capitalized German nouns for names and was confused by
instructions in the text; llama3.1:8b got all four test texts right in 0.5–2 s). Results are cleaned
(real occurrences only, capitalized, no placeholders, no leading lower-case word except particles such
as "von"); aliases a model returns are dropped, and parts of known names ("Vogt" of "Petra Vogt",
"Bau" of an ignored "Kesselring Bau") and genitive forms of them are skipped. New names go to
`found_names` (migration v20: name, kind, placeholder, status `auto | ignored`, the chat, reviewed,
engine) with the next placeholder free across the list and found names, and the list's own new
entries skip found placeholders too. Maps include found names with status `auto`; restoring also
looks placeholders up live, so a map made before a name was found still restores it. A failure
leaves the request masked by the list only and shows in Settings → Privacy. Events:
`names_found`. API: `GET /api/pseudonyms/found`, `PATCH` (status), `POST …/found/review`, `POST
…/found/list` (to the list, same placeholder), `DELETE`, `GET /api/pseudonyms/detection`. UI: a notice
above the composer for unreviewed names in the chat; a "Names found in chats" table in Settings →
Privacy with the engine choice and "also places". Listed names also match with a genitive s
("Annas" → `[PERSON_1]s`; capitalized names of three letters or more). Titles are taken off people
("Herr Okonkwo" → "Okonkwo", "Dr. Ines Kraft" → "Ines Kraft") and "Firma" off organizations, so the
title stays readable in front of the placeholder. GLiNER (`urchade/gliner_multi-v2.1`, ~50 ms per text
on this Mac after a one-time model download) keeps people from 0.3, places from 0.5 and organizations
from 0.7: "Ada" in a sentence that also gave instructions scored 0.35, "Schule" scored 0.63 as an
organization, and nothing else on the test texts (German, English, French, with and without names)
scored below 0.5. On eleven test texts GLiNER and llama3.1:8b found the same names; both missed a
one-word company ("Ostwerk"); neither flagged anything in texts without names.

In the chat header the **Mask** menu holds both switches, **Names** and **Identifiers**, each falling
back to the project's default (the project's settings page sets `pseudonymize` and `mask` for new chats); the
button reads Mask, Names masked, IDs masked or Masked, and is highlighted only when an online model
is chosen and something would be replaced.

Pattern masking (`masking.ts`) runs before names: emails, phone numbers (7–15 digits, not dates, not
the tail of an account number), IBANs (mod-97), card numbers (Luhn), optionally IPv4, and custom
regexes (`pseudonyms.yaml` `patterns:`). A value's key is normalized (phone digits with +, IBAN without
spaces, lower-case email) and its placeholder stored in `masked_values` (migration v15), so it stays
the same across chats; restoring looks any `PREFIX_n` up there. When placeholders were used, a system
note tells the model to use them as written.

### 5.6 Model behavior policy: routing and source verification

A separate policy (`~/.myllama/behavior.yaml`, overridable per project in `project.yaml` under
`behavior:`) decides **where an answer may come from** and **how its sources are checked**.

*As built:* not as a policy. There is no `behavior.yaml` and no router: the composer's switches decide
what an answer may draw on (web search, library, tools, research), and each answer records them
(§5.4 "Answer details"). Of the verification steps, citation integrity is built (`[n]` must point to a
source given that turn; answers whose numbers don't match are shown without broken links), and claim
support is an on-demand **Check citations** action on an answer (`citationCheck.ts`): one model call
per cited source judges each citing sentence supported / partial / unsupported / unclear with a
quote, and a verdict whose quote isn't in the source is downgraded. Reference existence,
self-consistency, `repair` and `block` are not built.

#### Request routing

Each turn gets a **route** before the model is called:

| Route | Meaning | Prompt contract added |
|---|---|---|
| `context` | answer only from what's in context: attachments, project docs, library (RAG) hits, open documents | "Use only the sources below. Cite every claim as [n]. If the sources don't contain the answer, say so." |
| `model` | the model's own knowledge, no retrieval | "Answer from your own knowledge. Don't invent citations; if you mention a source, say it is from memory." |
| `web` | search first (§5.2), then answer from results | same as `context`, with web results as the sources |
| `tools` | (later, §5.5) the model may call tools | per tool |
| `auto` | the router picks (below) | the picked route's contract |

**How `auto` decides**, in order (first match wins):

1. **Explicit signals:** slash commands (`/search`, `/lib`), @-mentions, the composer's tools toggles, a
   project's forced route.
2. **Rules:** regexes and keywords from config (e.g. "latest", "today", a year ≥ the model's cutoff →
   `web`; "in this document", "according to the file" → `context`).
3. **Retrieval check:** run library/project retrieval first; if the best hits clear
   `minRetrievalScore` and cover the question, use `context` (Corrective-RAG style: retrieval that
   looks weak escalates instead of being forced on the model).
4. **Classifier:** a small, fast model (default: a local Ollama model) returns structured output
   `{needsFreshInfo, answerableFromContext, needsTools, confidence}`; below `minConfidence` it falls
   back to `fallbackRoute` (Adaptive-RAG / Self-RAG style routing).

The chosen route shows as a chip on the answer ("From: Library · 3 sources" / "From: model knowledge")
and **Retry with route ▾** re-runs the turn with another route. Every routing decision is stored on
the node (`route`, `reason`, classifier output) so it can be audited and tuned.

#### Response verification (hallucinated sources)

Checks run after the answer streams, cheapest first; each can be `off`, `annotate` (badges only),
`repair` or `block`:

1. **Citation integrity** (deterministic, always on, ~free): every `[n]` points to a source that was
   actually given this turn; every URL, DOI or arXiv id in the text exists in the sources; quoted
   passages ("…") are found (fuzzy match) in the cited source.
2. **Claim support** (entailment): split the answer into claims, pair each with its cited passage, and
   score support with an NLI-style checker: a small local model (MiniCheck, HHEM, AlignScore class)
   or an LLM judge. Result per claim: supported / partial / unsupported / uncited.
3. **Reference existence** (for `model` route answers that cite things from memory): resolve URLs
   (HTTP HEAD), DOIs (doi.org / Crossref), and paper titles (OpenAlex / Semantic Scholar); flag ones
   that don't resolve or whose metadata doesn't match.
4. **Self-consistency** (optional, expensive): sample N extra answers and flag claims that don't recur
   (SelfCheckGPT-style). Off by default.

**Actions:** `annotate` underlines unsupported sentences and adds a verification badge
("4/5 claims supported · 1 source not found"); `repair` asks the model to rewrite or drop unsupported
sentences given the checker output (RARR / Chain-of-Verification style), shown as a new version of the
answer (§4.5) so the original stays; `block` hides the answer behind a warning. All results are stored
with the node and counted in usage statistics (kind `verify`).

Where the provider has native citations (Anthropic `citations` on document blocks, web search result
citations), those are used as the source mapping and check 1 becomes exact rather than fuzzy.

#### Reference approaches

Listed from memory as starting points; check each repo's current state and license before adopting.

| Approach | What it does | Use here |
|---|---|---|
| SelfCheckGPT (`potsawee/selfcheckgpt`) | sample-consistency hallucination detection, no external sources | check 4 |
| FActScore (`shmsw25/FActScore`) | split into atomic facts, verify each against a knowledge source | claim splitting in check 2 |
| SAFE / LongFact (`google-deepmind/long-form-factuality`) | per-fact verification with search | check 2 with web |
| RARR (Gao et al., 2022) | research-and-revise: find evidence, then edit unsupported text | `repair` action |
| Chain-of-Verification (Dhuliawala et al., 2023) | model drafts verification questions, answers them independently, revises | `repair` action |
| ALCE (`princeton-nlp/ALCE`) | benchmark + metrics for citation recall/precision | eval set for checks 1–2 |
| MiniCheck (`Liyan06/MiniCheck`), AlignScore, Vectara HHEM (`vectara/hallucination-leaderboard`) | small grounding / entailment models | local checker for check 2 |
| RAGAS (`explodinggradients/ragas`), TruLens, DeepEval | faithfulness / groundedness metrics for RAG | offline evaluation of the whole pipeline |
| Self-RAG (`AkariAsai/self-rag`), Corrective RAG, Adaptive-RAG | retrieve-or-not decisions and retrieval quality gates | routing steps 3–4 |

---

## 6. Context management

### 6.1 Context assembly order

Stable parts first so provider prompt caching hits:

1. **Global system prompt** — `~/.myllama/AGENTS.md`.
2. **Project modules** — enabled prompt modules of the active project, in order (§6.3).
3. **Pinned project documents** (§7.3).
4. **Skills index** — one line per skill (name + description) (§6.4).
5. **Tool definitions** (sent in the provider's tools field; counted in the meter).
6. **Chat-level system prompt** (`/system`), if any.
7. **Compaction summary** if the history was compacted (§6.5).
8. **History** — active path messages after the summary.
9. **Open canvas documents** — current version of each open or referenced document (§7.2).
10. **This turn's attachments / RAG block / @-mentions**.
11. **User message**.

Each segment is tagged with its source so the meter and "View context" can show it.

### 6.2 Context usage view

- Composer shows a small ring: `62% of 200k`, turning amber near the auto-compact threshold and red
  when the next send won't fit. Hover shows the top three segments.
- The context drawer shows a stacked bar and table per segment (tokens, % of window), plus the
  reserve for output (`max_tokens`) and the auto-compact threshold line. Segments expand to their
  items: each project module, pinned doc, open document, attachment, RAG chunk, tool definition, and
  the history split into turns, with the largest items first so it is obvious what to drop.
- **Switching model** shows a preview of the same context against the new model's window (and
  its tokenizer, where known) before you send, e.g. "fits: 41% of 1M" or "won't fit in 32k: compact or
  drop 12k".
- "View context" opens the exact assembled request (redacting API keys), with per-segment toggles to
  exclude something for the next turn.
- Counting: exact pre-send counts where the provider offers them (Anthropic `count_tokens`); for Ollama
  and OpenAI a local estimate (model tokenizer when known, otherwise a chars/4 heuristic marked "≈"),
  corrected after each response from the provider's reported usage (`prompt_eval_count` for Ollama,
  `usage.input_tokens` for the APIs).
  *Revised after M12:* a calibrated total is split into myllama's segments, scaled only within
0.8–1.25 (tokenizer differences), and a `provider` segment for the rest (Claude Code's or Codex's
own prompt and tools, chat templates), so that overhead isn't shown as part of the system prompt.
Usage carries `contextTokens`, the first model call's input: Claude Code's from the first
`message_start`, Codex's only when it made one call (`null` otherwise). Anchors and calibration use
it, since `inputTokens` sums every call of an agent run or tool loop; agent mode calibrates under
`<ref>#agent`. Migration v13 cleared the Claude Code / Codex calibrations learned before.

*As built (M4):* no local tokenizers. Each answer stores the heuristic size of what it was sent;
  the next estimate is that answer's reported input tokens plus the heuristic growth since, scaled
  by a per-model ratio learned from consecutive sends (so fixed overhead such as chat templates or
  Claude Code's own prompt cancels out). A per-model offset covers the first send of a chat. Measured:
  within 2% from the third turn, 10–15% on a chat's first send. Ollama's window is read from
  `/api/ps` (the context the model was actually loaded with). For Claude Code, a resumed session also
  holds the previous answer's thinking, which is added to the growth.

### 6.3 Projects: modular prompts

A project is a folder:

```
~/.myllama/projects/<slug>/
  project.yaml        # name, default model/effort/tools, library scopes, module order + enabled flags
  AGENTS.md           # project-level base prompt (appended after global)
  prompts/
    10-role.md
    20-style.md
    30-domain-glossary.md
  docs/               # project documents (§7.3): markdown you write or save from the canvas,
                      #   plus added files (PDF, DOCX…) with their extracted text cached next to them
```

- Modules are markdown files with optional frontmatter (`title`, `enabled`, `when: [model refs]`)
  so a module can apply only to e.g. small local models.
- Variables: `{{date}}`, `{{project.name}}`, `{{user.name}}` rendered at send time. Volatile ones (date)
  go after the last cache breakpoint so caching still works.
- The UI edits these files directly in the markdown editor (§7.1), with a live token count per
  module, drag to reorder, and an enable toggle. External edits are picked up by the file watcher.
- Chats belong to at most one project; the project's defaults apply to new chats in it.

*As built (project page, after M12):* `/p/:id` opens on the project's chats, newest first, with a
search box once there are more than 8, a line saying what new chats start with (model, effort, the
privacy switches; it links to the settings) and **New chat**. `/p/:id/settings` holds the name and
description, defaults for new chats (model, effort, mask names, mask identifiers), the prompts
(`AGENTS.md` and modules in the editor), project documents and **Delete project** (the folder moves to
`~/.myllama/.trash/`; its chats stay, outside the project). A new project and the chat header's
project menu open the settings; the sidebar opens the chats.

### 6.4 Skills

- A skill is a folder with `SKILL.md` (frontmatter `name`, `description`) plus optional resources,
  the same format as Anthropic Agent Skills / Claude Code skills, so existing skills can be reused.
- Sources (configurable): `~/.myllama/skills/`, `<project>/skills/`, and optionally `~/.claude/skills/`.
- **Indexing**: at startup and on change, the server reads frontmatter only and builds the skills
  index (name, description, path, token size). Only this index goes into the context.
- **Loading**: the model calls `load_skill(name)` to pull the full body (and lists resource files it
  can then read with `read_skill_file`). The user can force-load with `/skill name` or `@skill`.
- Models without tool support get the index plus "say LOAD_SKILL:name" convention handled by the server.
- Skills page: list, search, enabled per project, token size, last used.

*As built (M10):* `skills.ts` scans `~/.myllama/skills`, `projects/<id>/skills` (that project's chats
only) and, only when turned on, `~/.claude/skills` (`config.yaml` `skills.claude`: `off` by default,
`top`, or `all` for the nested synced skills), first name wins in that order, and watches the
folders. myllama's skills are its own: Claude Code's would bring the user's coding tooling into
every chat, so the Skills page imports them instead (`POST /api/skills/import` copies the folder
into `~/.myllama/skills` without dot files, caches or symlinks; `read_skill_file` maps a path into
another copy of the skill folder, such as the Claude Code one it came from, onto the copy). The index is a system
segment ("Skills index" in the meter). Tool-calling models get `load_skill` and `read_skill_file`
(text files inside the skill folder only, realpath-checked; absolute and `~/` paths that point inside
it are accepted, since skills often name their files that way). Other models, including the Claude
subscription, are told to reply `LOAD_SKILL: name` / `READ_SKILL_FILE: name path`: the loop holds
back the start of each round while it could still be such a line, then answers it as a user turn
and runs another round (counted against the 8-round cap), recording it like a tool call.
`/skill name` at the start of a message is expanded when the context is assembled, so it stays in
history. Switches live in `config.yaml` `skills.disabled` (global, not per project yet); uses are
counted in `skill_usage` (migration v10). Verified: `spec-gist` from `~/.claude/skills`, unchanged,
loaded and followed with its lens files by qwen3.6 (tools) and by Haiku on the subscription
(`LOAD_SKILL`).

### 6.4a Memory (added after M12)

`memory.ts`: `~/.myllama/memory.md` (all chats) and `projects/<id>/memory.md` (that project's chats),
one memory per line, HTML comments ignored. When `memory.enabled` (default on), `ContextService`
adds a `memory` segment after the skills index ("# Memory" with "About the user" and "This project"),
so the meter shows it and prompt caching keeps it in the stable prefix. Models that call tools get a
local `remember` tool (`{fact, scope: all | project}`, policy `auto`, real values even when masked);
`/remember text` in the composer and `POST /api/memory` add a line; the editor opens both files
(Settings → Memory, project settings). Lines are de-duplicated case-insensitively. Not built: memory
from past chats without being asked (ChatGPT's "reference chat history"), and a per-chat switch.

### 6.5 Compaction

- **Auto**: when the assembled context would exceed `compaction.autoThreshold` (default 80% of the
  usable window after output reserve), compact before sending.
- **Manual**: `/compact [focus instructions]` or the "Compact now" button.
- **How**: a summarizer model (configurable; default a fast local or cheap model) receives the
  history up to a cut point (keeping the last N turns verbatim, default 4) and produces a structured
  summary (goals, decisions, facts, open questions, files referenced). The summary becomes a
  `summary` node in the tree; the original nodes are kept and remain viewable/searchable, so
  compaction is non-destructive and branches made before it are unaffected.
- **Provider-native**: for Anthropic, optionally use server-side compaction (beta) instead; for Claude
  Code / Codex the agent compacts itself and myllama only shows it.
- The meter shows before/after; a "compacted here" divider in the chat can be expanded.
- *As built (M4):* the summary node is a child of the last summarized node (never on a visible
  path); a path uses the newest summary whose cut lies on it, so editing above the cut sends the full
  history again. Repeated compactions fold the previous summary in. Histories larger than the
  summarizer's window are summarized in chunks. A Claude Code session started before the compaction
  is not resumed (it still holds the full history). Provider-native compaction is not used yet.

### 6.6 Token and usage statistics

**Recording.** Every provider call writes one `usage_event` row, including the calls you don't see
directly (compaction, chat titles, research workers, reranking, editor AI commands, embeddings):

```ts
UsageEvent {
  id, ts, conversationId?, nodeId?, projectId?, documentId?,
  provider, modelRef,
  kind: "chat" | "tool_loop" | "compaction" | "title" | "research" | "editor" | "embedding" | "rerank",
  billing: "api" | "subscription" | "local",
  inputTokens, outputTokens, reasoningTokens?, cacheReadTokens?, cacheWriteTokens?,
  contextWindow, contextUsedAtSend,            // how full the window was for this call
  segments?: Record<SegmentKind, number>,      // context composition at send (§6.1)
  ttftMs, durationMs, outputTokensPerSec,
  costUsd?                                     // computed from models.yaml pricing at the time of the call
}
```

Prices are snapshotted into each row, so later price edits don't rewrite history. Token counts come
from the provider's reported usage; counts that are estimates are flagged and shown with "≈".

**Where it shows**

1. **Message footer:** tokens in / out / reasoning / cached, tokens per second, time to first token,
   cost. Hover for the full breakdown, including the tool-loop calls behind that answer.
2. **Conversation stats** (context drawer → Stats tab):
   - context composition now (stacked bar, §6.2);
   - context growth over turns (stacked area by segment, with compaction points and model switches marked);
   - totals: tokens in/out, cost, cache hit rate (`cacheRead / input`), number of calls by kind;
   - per-branch totals, since retries and branches cost tokens too.
3. **Stats page** (sidebar → Stats), filterable by date range, provider, model, project and kind:
   - tokens and cost per day (stacked by provider or model);
   - top conversations and projects by cost and by tokens;
   - cache hit rate per provider, to check that prompt caching is working;
   - **local model performance:** tokens/s and time to first token per Ollama model, by context size,
     to compare models and quantizations on this machine;
   - background work: tokens used by indexing, embeddings, compaction and research;
   - subscription providers (Claude Code / Codex): tokens and number of turns; usage limits are shown
     only where the SDK reports them.
4. **Export:** CSV or JSON of usage events for any filter.

**Budgets (optional):** daily or monthly cost limits per provider or project. The composer warns
before a send that would exceed one (using the pre-send estimate), and deep research runs stop at their
own budget (§5.3).

Statistics are stored only in the local database and never leave the machine.

*As built (M6):* costs are computed when a call is recorded (`pricing.ts`: built-in Claude API list
prices including cache read/write rates and Haiku 5.5's long-prompt tier, or `models.yaml` pricing);
API calls recorded before a price was known are priced once at startup. Chat calls store their
context composition (`segments`, scaled to the measured total) for the growth chart. Project is
taken from the chat at query time, so moving a chat moves its usage. "Per-branch totals" are shown
as this path, the whole chat, and chats branched from it. Budgets live in `config.yaml` under
`budgets:` and are edited on the Stats page; research runs stop at their own cost budget and at a used-up
Stats budget (M12).

---

## 7. Documents and editing

### 7.1 Markdown editor

One editor component (`packages/editor`, CodeMirror 6) is used everywhere a markdown file is edited:
global and project `AGENTS.md`, prompt modules, `SKILL.md` files, project documents, the canvas's
edit mode, and the chat-level system prompt. The same component in YAML mode, with schema
validation, edits the config files.

- **Modes:** Source · Split (live preview, scroll-synced) · Preview. The preview uses the shared
  renderer (§4.6), so it matches the chat exactly.
- **Frontmatter:** folded by default; validated against the schema for that file type (prompt
  module, skill, project doc), with errors inline.
- **Token count:** live count for the file and the current selection, for the model that will use it,
  shown in the status bar next to words and lines.
- **Editing aids:** toolbar and shortcuts for headings, emphasis, lists, links, code, and tables
  (table insert + Tab navigation); outline panel from headings; find/replace; pasting a URL over a
  selection makes a link; pasting an image saves it to the document's `assets/` folder and links it.
- **AI commands on a selection** (`Cmd+K`): Rewrite, Shorten, Expand, Fix grammar, or a custom
  instruction. The result appears as an inline diff to accept or reject, never applied silently.
  Uses the configured `editor.model` (default: the current chat model).
- **Saving:** autosave after 1s idle, atomic write (temp file + rename). The file watcher detects
  external edits: with no unsaved changes the editor reloads silently; otherwise it shows a conflict
  banner with a diff and Keep mine / Take theirs.
- **History:** each save is kept as a version in the DB (last 50 per file by default) with restore and diff.
- **WYSIWYG** is not in v1: markdown source is the single source of truth, so files stay clean for git
  and other tools. A WYSIWYG mode (Milkdown/TipTap) is an open question (§11).

### 7.2 Canvas for generated documents

Long-form outputs (reports, specs, letters, code files, diagrams, HTML pages) live in a canvas
next to the chat instead of scrolling away in the stream. Both you and the model can edit them,
and every change is a version.

**How a document gets into the canvas**

- The model calls `create_document({title, type, language?, content})` when its output is a
  standalone deliverable. Setting `canvas.auto`: `auto` (model decides) · `ask` · `off`.
  Deep research reports (§5.3) always open in the canvas.
- You click **Open in canvas** on a message or code block, run `/canvas [title]`, or create a new document.
- Models without tool use: the system prompt asks them to wrap deliverables in
  `<document title="…" type="…">…</document>`; the server turns that into a document as it streams.

**Types:** markdown, code (any language, Shiki-highlighted), mermaid, HTML (previewed in a sandboxed
iframe: `sandbox="allow-scripts"` without same-origin, strict CSP, no network by default), CSV
(grid view), SVG.

**Layout:**

```
┌ canvas ─────────────────────────────────────────────────────────────┐
│ Q3 market report  · markdown   ‹ v4 ›  [Preview|Edit|Split|Diff]     │
│                       [Save to project] [Export ▾] [⧉] [⤢ pop out] ✕ │
├──────────────────────────────────────────────────────────────────────┤
│  # Q3 market report                                                  │
│  …selected text…  ┌ Ask · Edit with instruction · Explain ┐          │
│                   └──────────────────────────────────────┘          │
└──────────────────────────────────────────────────────────────────────┘
```

Opens as a side panel (default), a full-window overlay (`⤢`), or a separate browser window that
stays in sync over SSE. Several documents can be open as tabs.

**Model edits.** `update_document({id, baseVersion, edits: [{find, replace}] | content})` — targeted
find/replace edits for long documents, a full rewrite only when most of it changes. Each call
creates a new version; changes stream into the canvas live, and the chat shows a compact card
("Edited *Q3 market report* → v4, 3 changes", click to see the diff). If `baseVersion` is not
current (you edited meanwhile), the server rejects the edit and returns the current text so the
model re-applies on top of your changes instead of overwriting them.

**Your edits.** Direct edits are saved as `author: user` versions (squashed while you type, one
version per editing session). On the next turn, open documents go into the context as an
"Open documents" segment with id, version and current text, plus a short note of what you changed
since the model last saw it.

**Selection actions.** Select text in the preview or editor → **Ask** (quotes the selection into the
composer), **Edit with instruction** (model returns an edit limited to that range, shown as a diff),
**Explain**.

**Export:** Markdown, self-contained HTML, PDF and DOCX via Pandoc when installed (otherwise the
browser's print-to-PDF), code as a file with the right extension; Copy as markdown or rich text.

**Data model**

```ts
Document {
  id, title, type, language?,
  conversationId?, projectId?, path?,       // path is set once saved to a project
  currentVersionId, createdAt
}
DocumentVersion {
  id, documentId, parentVersionId?, content,
  author: "user" | "model", nodeId?,          // the chat message that produced it
  modelRef?, createdAt
}
```

Versions link to chat nodes, so the canvas follows the conversation tree: when you switch to another
branch, it shows the version that belongs to that branch (with a note if a newer version exists on
another branch).

*As built (M5):* there is no tool runtime yet (M8), so all models use the tag convention: the
system prompt (when `canvas.auto: auto`) describes `<document title type>`, `<document id base>`
(full rewrite) and `<edit document base><find/><replace/></edit>`. A streaming parser
(`docstream.ts`) splits them from the chat text, and each block becomes a version tied to the
answer's node. Edits apply to the version on the answer's branch; finds that don't match exactly once
are reported, not retried. Several edits to one document in one answer make one version. User
versions carry the leaf they were made on. Open documents go in front of the current user message
(not the system prompt), so they never stay in the history; earlier answers show as short notes
("Wrote the document … v1"). "Ask" mode for `canvas.auto` is not built.

### 7.3 Project documents

Projects hold documents as well as prompts: reference material, drafts, outputs to keep.

**Adding documents**

- Drag files onto the project page or its Docs panel, or use the file picker.
- **Save to project** from the canvas or any assistant message.
- **Add to project** on an attachment chip in a chat.
- **Link from the library:** pick library files; they are referenced, not copied, and stay in sync.
- **New document:** opens the editor (§7.1) on a new `.md` file.
- The model can propose saving with `save_to_project({documentId, path?})` (approval: `ask` by default).

**Storage.** Everything lives in `projects/<slug>/docs/`. Markdown documents are `.md` files with
frontmatter (`id`, `title`, `context`, `source` conversation). Added binary files (PDF, DOCX, …) are
copied there; their extracted text is cached by hash in `data/files/` (§5.1). Library links are listed
in `project.yaml` under `docs.links`. Files dropped into `docs/` from Finder appear automatically.

**Context mode per document**

| Mode | Behaviour |
|---|---|
| `pinned` | full text in every turn of every chat in the project (warns when pinned docs exceed 25% of the default model's window) |
| `indexed` (default) | chunked into a project-scoped index; the model uses `project_search`, or it is retrieved automatically like RAG (§5.4) |
| `manual` | only when @-mentioned in a message |
| `off` | kept in the project, never sent |

*As built (M5):* context modes are pinned / manual / off. `indexed` arrives with the index (M9);
until then the default is `pinned`. Only text files can be added (no extraction yet), and library
links are not built.

**Project page:** a documents table (name, type, size, tokens, context mode, last edited, source
chat), with Open in editor / Open in canvas, bulk mode changes, and a summary bar of pinned tokens
against the default model's context window.

---

## 8. Configuration

### 8.1 `~/.myllama/` layout

```
~/.myllama/
  config.yaml          # general: UI, defaults, library roots, search backend, compaction, server port
  providers.yaml       # endpoints and enable flags (no secrets)
  models.yaml          # model aliases, favorites, per-model overrides (num_ctx, pricing, effort levels)
  mcp.yaml             # MCP servers (Claude Desktop-compatible shape)
  pseudonyms.yaml      # names and masking patterns for online models (§5.5a)
  secrets.env          # fallback secret store (chmod 600) — only if Keychain unavailable
  AGENTS.md            # global system prompt
  projects/<slug>/...  # see §6.3 (project.yaml, AGENTS.md, prompts/, docs/, skills/)
  skills/<name>/SKILL.md
  claude-code/ codex/ vibe/  # empty working folders for the subscription providers' chat sessions
  data/
    myllama.db         # conversations, nodes, documents + versions, usage events, library index,
                       #   research jobs, skill usage, masked values
    files/             # content-addressed uploads + extraction cache
    research/          # notes and sources of deep research runs
```

### 8.2 Rules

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

## 9. Server API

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

---

## 10. Milestones

All built and verified against their "done when" (see each section's *As built* note).

| # | Scope | Done when |
|---|---|---|
| M1 | Skeleton: monorepo, server, UI shell, SQLite, Ollama chat streaming, model picker, full markdown rendering (§4.6), usage events recorded from day one | can chat with a local model; code, math, tables and mermaid render while streaming |
| M2 | Conversation tree: copy/edit/retry/branch, sibling navigation, stop | all six message actions work and survive reload |
| M3 | Anthropic + OpenAI adapters, effort mapping, keys in Keychain, Settings UI from schema, YAML sync | switch models mid-chat across three providers |
| M4 | Markdown editor (§7.1); context assembler, meter, AGENTS.md, projects with modules, manual + auto compaction | prompts editable in-app; meter matches provider-reported usage within 5% |
| M5 | Canvas (§7.2): create/update tools, versions, diff, selection actions, export; project documents (§7.3) with context modes | a report is drafted in the canvas, edited by both sides, saved to a project and used in a new chat |
| M6 | Token statistics (§6.6): message footer, conversation Stats tab, Stats page, budgets, export | totals match provider dashboards for a test day |
| M7 | Ollama model management UI (pull/delete/copy/create/ps/unload) | full lifecycle without the CLI |
| M8 | Files pipeline + py-worker; tool runtime; web search (native + SearXNG/Brave) | PDF with tables answered correctly; cited web answers |
| M9 | Library RAG: indexer, hybrid search, citations, Library page | answers cite file + page from the shared folder |
| M10 | Skills index + load_skill; MCP client | an existing Claude Code skill works unchanged |
| M11 | Claude Code + Codex providers (chat mode, then agent mode) | a chat runs on the subscription and resumes after restart |
| M12 | Deep research jobs (report opens in the canvas) | report with citations, budgets enforced, resumable |

**After M12**

| Change | Where |
|---|---|
| Skills are myllama's own; Claude Code skills are imported, not used directly | §6.4 |
| Context meter: the provider's own prompt and tools shown apart; calibration from the first call's context, agent mode apart | §6.2 |
| Agent mode: Claude Code limited to its core tools (35k → 9k tokens per call) | §3.5 |
| Codex gets myllama's tools through a loopback MCP endpoint | §3.5 |
| Privacy: pseudonymized names and masked identifiers for online models | §5.5a |
| Privacy: separate per-chat switches for names and identifiers (migration v16), project defaults for both | §5.5a |
| Mistral: the API (`mistral`) and the Vibe subscription (`vibe`), with myllama's tools over Vibe's agent socket | §3.4a, §3.5 |
| Refactor: the chat module split into `chat/`, shared helpers, the chat view split into hooks | §2.3 |
| Projects open on their chats; settings on their own page (`/p/:id/settings`) | §6.3 |
| Library on or off per chat and per project; each answer records its model and parameters | §5.4 |
| Starred answers and a Starred page | §4.4 |
| Queue and steer messages while an answer runs | §4.3 |
| Memory (memory.md, a project's memory.md, the remember tool, /remember) | §6.4a |
| Compare models side by side (parallel retries of one answer, shown in columns) | §4.4 |
| Search across chats: SQLite FTS5 over message text (`nodes_fts`, migration v19), the Search page | §4.5 |
| Voice: dictation with whisper.cpp on this machine, answers read aloud with local voices | §4.7 |

### 10.1 Planned: M13–M19

Ideas collected on 2026-11-28, ordered by value for one daily user and by what each needs from the
ones before it. None is built yet. One piece runs through them: **finding entities in text** (M13)
serves masking, the semantic layer (M15–M16) and research (M17), so it comes first.

| # | Scope | Builds on | Size | Done when |
|---|---|---|---|---|
| M13 ✓ | Names found by a local NER model and masked, not only listed names (built and tested live with GLiNER and with a local model) | §5.5a, py-worker | 2–3 days | a German email naming unlisted people and companies (including forms like "Annas") reaches Claude with every name replaced, and the answer reads with the real names |
| M14 | Deep research asks clarifying questions before it plans | §5.3 | ~1 day | a vague question gets 2–4 questions with suggested answers; answering or skipping them shapes the plan |
| M15 | Semantic extraction: entities, relations, glossary, taxonomy, graph view | M13, §5.4, §7.2 | 2–3 weeks | from ten library files: a glossary and a taxonomy with page citations, a graph you can browse, and a chat that answers from the graph |
| M16 | Ontologies, Obsidian vaults and a model-kept wiki | M15 | ~1 week | an imported SKOS vocabulary steers extraction; a vault's links show in the graph; new notes are written back after review |
| M17 | Research workspace: a tree of questions you and the model edit, run and answer | M14, M15, §5.3 | 1–2 weeks | a project holds a question tree; the model suggests sub-questions, each runs on its own, and the report is built from the answered tree |
| M18 ✓ | Hooks and hard rules; tools from OpenAPI specs | §5.5, §6.4 | 4–6 days | a rule blocks a tool call that matches it, even when the model insists; an API added from its spec is callable with approval |
| M19 | Notebook canvas: Python cells in the browser (Pyodide), then a sandboxed runner and background scripts | §7.2 | 3–5 days (v1) | a model-written notebook runs in the canvas on an attached CSV and keeps its outputs per version |

#### M13 Named-entity detection for masking

*Built 2026-11-28; see §5.5a "Name detection (M13, as built)" for what was built and how it differs.*

Today names are masked only when they're listed in `pseudonyms.yaml`; a local model can suggest
names (`POST /api/pseudonyms/suggest`), but nothing finds them at send time.

- **Detector:** a py-worker endpoint `POST /ner` running a GLiNER multilingual model on the CPU
  (downloaded once; labels are free text, so person, organization, location and project-defined
  labels such as "client" or "product" work without training). Without the worker, it falls back to
  the local model (the existing suggest call), else masking stays list-only and the Mask menu says so.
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

#### M14 Clarifying questions for deep research

Before planning, the research model returns up to four questions, each with a suggested answer
(scope, time range, region, depth, what the report is for). They show in the research card; you
answer, accept the suggestions or skip. The answers go into the plan prompt and the job's `input`,
so a resumed job keeps them. `research.clarify: auto | off` in config.yaml; `auto` skips the step
when the question is already specific (the model says so).

#### M15 Semantic extraction and the knowledge graph

You pick the content (library files or folders, attachments, canvas documents, a chat) and,
optionally, reference ontologies or a term list; myllama extracts entities and relations, each tied
to where it was found.

- **Store** (SQLite, new migration): `kg_entities` (label, type, aliases, description, project),
  `kg_relations` (source, predicate, target, confidence), `kg_mentions` (entity or relation → a
  library chunk, upload, message or document version, with the character range), `kg_schemas`
  (classes and predicates, imported or defined). Every fact keeps its sources, like library citations.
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

#### M16 Ontologies, Obsidian and a model-kept wiki

- **Import:** SKOS, OWL and RDF in Turtle, RDF/XML or JSON-LD, plus CSV term lists. Imported classes,
  predicates and labels become a project's `kg_schemas` and steer M15's extraction, so labels use your
  terms; imported instances join the graph as entities.
- **Obsidian:** a vault added as a library root of type `obsidian`. Front matter, `[[links]]`, tags
  and aliases become entities and relations without a model. Write-back creates or updates notes in a
  folder you choose, always as a diff you approve, never touching notes you didn't allow.
- **Wiki:** a project option where the model keeps one Markdown page per important entity, updated
  from new sources with citations. Pages are versioned like canvas documents; the model edits against
  the version you last saw (as canvas edits do), so your own changes are never overwritten.

#### M17 Research workspace

A project tab with a tree of research questions. Each question has a status, notes, a model and a
budget. The model suggests sub-questions and follow-ups (from the plan or from findings); you accept,
edit, reorder or add your own. Each question runs as its own research job; its findings are cited
claims attached to the question and, after M15, linked to entities. A synthesis job writes the report
into the canvas from the answered tree. Clarifying questions (M14) apply per question.

#### M18 Hooks, hard rules and tools from APIs

*As built (2026-11-28).* **Rules** are in `rules.yaml` (not `hooks.yaml`), a project's `rules.yaml`
and a skill's folder `rules.yaml` (not front matter; read each time, active while the chat's path
loaded the skill by `/skill` or `load_skill`). `rules.ts` parses and validates them (event × action,
regexes, rewrite needs match and replace), `features/rules.ts` answers the hooks: `before_send` (in
the reply's model call, before masking, so rules see real values; each rule shows once per answer;
a block ends the answer with "Not sent: …"), `before_tool` (block → a denied call marked `blocked`,
the model told not to retry another way; ask → approval even for `auto` tools, with the rule's
message; rewrite → arguments), `after_tool` (block withholds, rewrite redacts), `after_answer` (notes,
added before the answer is saved). Firings are `{type: "rule"}` parts shown as rows; the last 200 are
in `GET /api/rules`. Commands run with `/bin/sh -c` in `~/.myllama`, the event as JSON on stdin,
exit 2 = deny, stdout JSON = `{decision, message, arguments, text}`, other failures are reported and
let the turn go on. The hook bus gained result-returning calls (`beforeSend`, `gate`, `afterTool`,
`afterAnswer`) and `extra_tools` / `tool_impl` for tools that change while running. **APIs**:
`apis.ts` reads OpenAPI 3 (JSON or YAML, local `$ref`s), one tool per operation (`api__<api>__<id>`,
≤64 characters), parameters and JSON body as the tool's schema, auth none | bearer | header | query
from `${keychain:api-<name>}`; GET/HEAD default to `auto`, others to `ask` (a tool's new
`defaultPolicy`), config.yaml `tools:` overrides per operation. Specs from URLs are cached in
`data/apis/`. Selected per chat as `api:<name>` in the Tools menu; agents get them as host tools.
Tested live: a block rule stopped web_fetch twice when the model retried with another URL; an ask
rule made the calculator wait for approval; before_send blocked a message with a password and a note
made the model answer in German; Claude listed and added notes through a local API (adding asked
first) and was blocked from deleting one by a rule.

- **Hooks:** rules in `hooks.yaml` (or a skill's front matter, active while it's loaded, or a
  project's) on `before_send`, `before_tool`, `after_tool` and `after_answer`, matched by tool, skill,
  project or a regex. Actions: block with a message the model sees, require approval, rewrite (regex),
  or run a command you configured, which gets the event as JSON and answers allow, deny or a change.
  They're enforced by myllama, so a model can't argue past them; every firing shows in the answer.
- **APIs:** add an OpenAPI 3 spec (file or URL) in Settings → Tools. You choose the operations;
  each becomes a tool with the API's auth from the secret store (bearer, header or query key).
  Defaults: `GET` calls `auto`, everything else `ask`. They're treated like MCP tools for masking.

#### M19 Notebook canvas and scripts

- **v1:** a canvas document type `notebook` with Markdown and Python cells. Cells run in the browser
  with Pyodide in a Web Worker: no access to your files or the network beyond what you hand in
  (attachments, library files, a URL you allow). Outputs (text, tables, charts) are saved with the
  version. Models write and edit cells like other canvas documents.
- **Later:** a `run_python` tool that runs on this machine with uv in a macOS sandbox (no network
  unless allowed, writes only to a scratch folder), so models can execute code during an answer; and
  scheduled background scripts, which need a job scheduler (also the base for scheduled automations).

### 10.2 Structure: a modular monolith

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

### 10.3 Planned: M20–M27

Collected on 2026-11-28 (second batch). Order: **M20 first** (the structure), then M18 (its hooks
become the bus), M21 with sub-chats, M15–M17 with **M27 as their test case**, then M22. M23–M26 fit
anywhere.

| # | Scope | Builds on | Size | Done when |
|---|---|---|---|---|
| M20 ✓ | Modular core: feature modules, hook bus, service supervisor (no new behaviour) | §10.2 | 3–5 days | every feature loads from `features/`; masking, memory and the library run on the hook bus; all tests pass unchanged |
| M21 ✓ | Context engine: rules kept through compaction, summary preferences, on-demand retrieval with handles, a retrieval trace, per-project retrieval policy, an outside store per chat; sub-chats | M20, §6 | 2–3 weeks | a chat over a 500-file folder answers with a few pulled sections instead of pinned files, shows what it pulled, and a hard rule survives three compactions |
| M22 ✓ | Agent workspace and orchestration: file tree and terminal, more tools, goals, sub-agents with their own context, fixed workflows, guardrails | M20, M21, M18, §3.5 | 2–4 weeks | a "read 50 files and summarize each" sub-agent returns summaries to the main chat; a workflow file runs the same steps twice with the same trace; a guardrail stops a command outside the folder |
| M23 ✓ | Annotations and marks: highlights and notes on messages, tags and colours on chats | §4.4 (stars), §4.5 (search) | 2–3 days | a highlighted passage with a note is found by search and listed per tag |
| M24 ✓ | Conversation mode: hands-free voice (speech detection, answers read while they stream, talking over an answer steers it); better local voices | §4.7, §4.3 | 3–5 days | a spoken back-and-forth of five turns without touching the keyboard, with one interruption that steers |
| M25 | More multimodal: GGUF models from Hugging Face (also with vision), text-to-image and image-to-image, text-to-audio | M20 services, §3.2 | 1–2 weeks | a vision GGUF pulled from Hugging Face describes an image; an image generated and then edited shows in the chat and the canvas |
| M26 | An OpenAI-compatible endpoint for other apps | §3, §6 | 3–4 days | an editor using `http://localhost:7331/v1` chats through the Claude subscription with a project's prompt and masking applied |
| M27 | Project templates for research strategies; first: due diligence on a deal room | M15–M17, M21, M22 | ~1 week | a new project from the template indexes a deal-room folder, classifies its documents, extracts parties, dates and obligations with sources, fills a risk checklist and writes a cited report |

#### M20 Modular core

*As built (2026-11-28).* `index.ts` now builds a kernel and loads 17 features from `features/`
(settings, projects, canvas, stats, uploads, library, skills, mcp, memory, privacy, voice, stars,
chat-search, ollama, research, agents, chat), each declaring `init`, `hooks`, `tools`, `services` and
`routes`; optional ones (memory, privacy, voice, stars, chat-search) can be left out with
`features.disabled`. On the hook bus: masking answers `privacy` / `privacy_parts` (the chat, the
context view, compaction, citation checks and research get their name map from it); memory adds to
`context` and `offer_tools` and registers `remember`; the library registers `library_search`.
Built-in tools can be registered by features (`registerTool`) and say themselves whether they run
locally (`local`, which replaced the `LOCAL_TOOLS` list) and why they're unavailable. The chat calls
`before_tool` (a block becomes a denied call the model is told about), `after_tool`, `after_answer`
and `before_compact`; nothing subscribes to these yet (M18 will). Services: the Python worker and MCP
(managed, restartable), whisper.cpp (command), Ollama, Claude Code, Codex and Vibe (external), shown
in Settings → Services with the features list. Found on the way: a restarted worker's old process
could null the new one when it exited (and leave orphans); fixed. Not done yet, still planned: each
feature's config.yaml section and migrations living with it (the schema and migrations stay in
`config.ts` and `db.ts`), the library's search-first step on a hook, and UI slots in the web app.

Moves code without changing behaviour, feature by feature, each step with the full test suite.
Order: the hook bus and `Feature` contract; then memory, voice, stars and search (small, self-contained);
then masking and name detection (the `before_send` hook replaces wrapping the provider); then the
library, skills and MCP; then research and agent mode. The `Service` contract (start, health,
capabilities, install extras, restart with backoff, logs) takes over the Python worker first, then
whisper.cpp and the agent CLIs. A Services view in Settings shows each one's state. The frontend
gets matching slots (composer buttons, answer actions, settings tabs, header menus) so a feature's
UI lives with it.

#### M21 Context engine

*As built (2026-11-28).* **Kept:** `keptFrom()` collects `rule:` lines of user messages (also
`regel:`, `règle:`, `regla:`) and messages marked Keep (`nodes.kept`, migration v21, `PUT
/api/nodes/:id/keep`) from the summarized part, after what earlier summaries kept, into
`CompactionInfo.kept`; the summary segment ends with a "Kept word for word" block. **Summary
preferences:** `project.yaml summary: {keep, maxWords, model}` go into the summarizer's prompt; the
model takes precedence over `compaction.model`. **Retrieval:** `conversations.retrieval` (v21), else
`project.yaml retrieval: {mode, budget}`; eager is the default and changes nothing. In lazy and hybrid
the pinned project documents not sent whole and big attachments (`handleOver`: 0 or 2,000 tokens)
become handles, listed in a "Documents you can read from" segment (`handles`) or as attachment stubs.
`retrieval.ts` has the outline (markdown headings, page ranges from `<!-- page N -->` markers),
`findSection` (§n = outline position; a bare number or "Section n" = a heading numbered so), and the
tools `list_documents`, `outline`, `read_section`, `read_pages`; a `DocSource` per turn joins library
files (`Library.docList()` with token sums; only when the chat uses the library), project documents,
attachments and the scratch store. Reads and library passages count against the turn's budget
(`ToolResult.pulled` → `ToolCallRecord.pulled`, `ReplyParams.retrieval`); reads past it are refused
with a message. **Scratch:** table `scratch` + `scratch_fts` (v22); `web_fetch` keeps pages there in
lazy/hybrid and returns the first 3,000 characters with a handle; `save_note`, `search_scratch`.
**Trace:** `RetrievalTrace.tsx`, a vertical graph from the tool rows. **Sub-chats:** `delegate`
(`chat/subchat.ts`) runs up to six rounds on the same masked model call with the tools whose policy
is `auto` among the reading and search tools, an empty context, its own budget; only the text comes
back, its steps in the row's summary; not offered to agent providers. Tested: three compactions kept
a `rule:` and Claude followed it afterwards; a 504-file library (a generated deal room) answered with
4 searches (≈19k of a 20k budget) and found all six change-of-control clauses correctly; a local
model (Qwen 3.8) delegated reading two sections and reported correctly (which showed "section 4"
meant the heading, now handled). Not built: embeddings for scratch search (keyword only), a
"Documents" choice for a chat before its first message, the "find the best" idea (§11).

The context window becomes a **view** on a larger store, filled by policy instead of all at once.

- **Kept rules.** Lines marked as rules (in AGENTS.md, a project prompt or a chat: `rule:` or a
  pinned message) are never summarized away: compaction keeps them word for word, whatever their age,
  overriding the keep-recent rule.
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

#### M22 Agent workspace and orchestration

*As built (2026-11-28).* **Workspace tools** (`workspace.ts`): agent mode for any model that calls
tools and runs myllama's loop: `list_files`, `read_file`, `search_files` (JS walk, skips .git,
node_modules…), `write_file`, `edit_file` (unique match, diff in the result) and `run_command` (`sh -c`,
120 s default, 600 max); writes and commands default to `ask` (`BuiltIn.defaultPolicy`); paths are
resolved through links and the nearest existing parent and must stay in the folder; 40 rounds
(`AGENT_MAX_ROUNDS`). **Guardrails** (`guardrails.ts`, config.yaml `guardrails`): `checkCall` for the
folder (+ `folders`), commands (built-in deny list, `deny`/`allow` globs, absolute paths, `~` and
`cd ..` outside the folder; programs under /usr, /bin, /opt/homebrew and temp folders are allowed),
hosts (`web_fetch`, Claude's WebFetch); on the hook bus (`before_tool`) for myllama's tools and
through `AgentRequest.guard` → Claude Code's PreToolUse hook (deny with a reason) for its own; a
block is a "Guardrail" rule row. `overBudget` (tokens, minutes, dollars via pricing) ends an answer
with a last turn to wrap up. Codex and Vibe have no per-call hook. **Sub-agents:** `delegate_each`
(`chat/subchat.ts`, `pool` of 3) over items, results kept as a scratch item. **Workflows**
(`workflows.ts`, `ReplyTurn.runWorkflow`): YAML in `workflows/` (a project's first), inputs with
defaults, steps `tool`+`args` or `prompt` (+`tools`, `model`), `each:` over `{{steps.x.lines}}` or a
list, templates `{{inputs.x}}`, `{{steps.x.output}}`, `{{item}}`; prompt steps are helpers at
temperature 0; every step a row, the last output the answer, `ReplyParams.workflow` the trace;
`/workflow name k=v`, suggested in the composer; `GET /api/workflows`. **Goals:** `/goal [--tokens
N] [--minutes M] [--usd D] …` adds a note to keep working until done and report "Goal reached." /
"Goal not reached.", 40 rounds, the goal's budget over the guardrails'; the prefix is stripped from
what the model reads. **Workspace pane** (`WorkspacePane.tsx`, header **Files**): file tree and
viewer, the agent's commands (from the chat's rows, after each answer), and your own commands
(`POST /api/conversations/:id/workspace/run`, non-interactive, 120 s; no PTY, so no interactive
programs). Tested: a guardrail stopped Claude's `ls ~/Documents` (Claude then said so and ran `ls`
in the folder); Qwen 3.8 listed 50 files and summarized each through `delegate_each` in 218 s, then
named the highest fee correctly; a workflow ran the same three steps twice with the same trace and the
right largest fee; a `/goal` produced a correct, sorted summary file in 53 s. Not built: a real
terminal (PTY), live updates of the agent's commands in the pane while it streams, guardrails inside
Codex and Vibe beyond their sandboxes.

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

#### M23 Annotations and marks

Select text in a message to highlight it and add a note; tag chats and give them a colour. Notes and
tags are searchable (FTS, §4.5), listed on a Notes page per tag, and exportable with the chat.

*As built (2026-11-29).* A highlight (`annotations`, migration v23) is stored as its **quote and which
occurrence** of it in the message's text, not as DOM offsets, so it survives re-rendering and a
different theme; it is painted with the **CSS Custom Highlight API** (`::highlight(ml-green)` …),
which leaves React's DOM alone, and repainted when the messages change. Selecting text in an answer
or your own message (snapped to whole words) shows five colours and *Note…*; clicking a highlight
opens its note, tags and colour, or removes it. Tags are lower case, without `#`, words joined by `-`.
Notes are indexed in `annotations_fts` (quote, note, tags), and chat search returns them as **Note**
hits; a chat's own tags are matched too. Chats get tags and a colour in the header (a dot in the
sidebar, with the note count). The **Notes** page groups highlights by tag (a highlight with two tags
shows under both), `/notes?tag=x` lists one tag with the chats tagged with it, and both export as
Markdown. *Export with notes* writes the chat's active path with each message's highlights after it.
Verified on the test instance: a highlight made by mouse, with a note and tags, was found by search
("board memo"), listed under #todo, and exported with the chat (`notes.test.ts` covers the same).

#### M24 Conversation mode

Voice step 2 and 3 of §4.7: speech detection (Silero VAD in the worker or the browser) to know when
you stop; answers read sentence by sentence while they stream; speaking while it answers steers or
queues (as ⌘↵ and Enter do); a clear listening / thinking / speaking state. Better local voices
(Kokoro in the worker) as a choice next to the system voices.

*As built (2026-11-29).* **Listening** (`listen.ts`): the microphone (echo cancellation, noise
suppression on) feeds an AudioWorklet; `SpeechDetector` compares each 21 ms frame's loudness with a
noise floor it keeps learning (a steady noise with no pause for 30 s becomes the floor). A turn
starts with 90 ms of sound within 135 ms, ends after 900 ms of quiet, and is dropped under 350 ms; it
is sent as 16 kHz WAV with 600 ms from before the start. Silero runs in whisper-cli (`--vad`, when a
`ggml-silero-*.bin` is next to the Whisper model) rather than in the browser, so no model is
downloaded into the page. **Reading** (`speech.ts`): a `Reader` takes the answer as it grows, splits
`speakable()` text into sentences (a full stop ends one only before a space), and reads all but the
last until the answer is final; it picks the voice once from the first 80 characters. Kokoro
(`kokoro-onnx` in the worker's `tts` extra, model files in `~/.cache/kokoro`) makes each sentence as
WAV while the one before plays (about 6× real time here); it is used for the automatic voice where it
speaks the language. **The loop** (`useConversation`): listening → hearing → transcribing →
thinking → speaking → listening. Turns go out with `spoken: true`, which drops the canvas
instructions and adds a *Conversation mode* section to the system prompt (plain spoken sentences,
answer first, short unless asked); as a separate message after the question it made models answer
the note instead. While an answer is read, detection is stricter: it learns the speaker's level in
the first 600 ms and then needs 8 dB more, 240 ms of sound within 360 ms (speech dips between
syllables), and a transcript mostly made of words just read counts as echo. Talking over a running
answer steers it (`POST /nodes/:id/steer`); reading holds until the answer's steering mark appears,
then goes on from there, so the rest of the old answer isn't read. Over an answer that is only being
read, it stops and sends. "Stop" stops reading. A short answer can arrive whole as it finishes, so
the end of an answer is read from the saved node. **Verified** on the test instance with recorded
speech (macOS `say`) fed in as the microphone: five turns with Sonnet 5.5 and no keyboard. A spoken
"Make the keeper a cat instead." steered the story mid-answer, the next answer knew the keeper was
a grey tomcat, and all 21 sentences were read with Kokoro. Not verified: a live microphone with
speakers in the room (echo).

#### M25 More multimodal

- **GGUF from Hugging Face:** pull by `hf.co/<user>/<repo>:<quant>` through Ollama (which supports
  it), with the vision projector for multimodal models; shown in Local models with their size and
  capabilities.
- **Images:** text-to-image and image-to-image through Ollama image models (flux2-klein is installed
  here), as a tool and a composer mode; results in the chat and as canvas documents with versions.
- **Audio:** text-to-audio (speech through Kokoro; sounds or music where a local model exists),
  played in the answer and saved as an attachment.

#### M26 OpenAI-compatible endpoint

`/v1/chat/completions` and `/v1/models` on localhost, with a key per client. A client picks a model
and optionally a project (`model: "project/<id>/claude-code:sonnet"`), so its prompt, skills,
library and masking apply. Usage is recorded under the client's name.

#### M27 Research strategy templates: a deal room

A project template describes a research strategy: document types to recognize, what to extract
(with an ontology, M16), a question tree to start from (M17), a checklist, sub-agents to run (M22) and
a report layout. The first template is **due diligence on a deal room**: index the folder, classify
documents (contracts, financials, corporate, HR, IP), extract parties, dates, amounts, obligations,
change-of-control and termination clauses with page citations, fill a risk checklist, keep a Q&A log,
and write the report into the canvas. Masking (M13) applies throughout when online models are used.

---

## 11. Open questions

These are kept, with their answers, assumptions and comments, in [GAPS.md](GAPS.md) (G1–G16 below,
plus later architecture and process questions). The list here is a summary.

1. **Web app vs desktop shell** — still a localhost web app; documents pop out into browser windows.
   Open: wrap in Tauri for a dock icon and a global shortcut?
2. **Library location** — which folder(s) are the "shared folder"? iCloud/Dropbox folders need
   handling of placeholder (not-downloaded) files.
3. **Default local models** — which Ollama models should be the default chat, summarizer and
   embedding models? (Affects compaction and research worker defaults.)
4. ~~**Search backend**~~ — decided: both. "Auto" picks SearXNG if one runs (`services/searxng`),
   then a configured Brave or Tavily key, then DuckDuckGo and Wikipedia (no key); models with their
   own search can use it instead.
5. ~~**Agent mode for Claude Code / Codex**~~ — decided: in scope, per chat, built in M11.
6. **WYSIWYG editing** — is source + live preview enough, or should the editor and canvas also offer a
   rich-text (WYSIWYG) mode? It adds a second editing model and can reformat markdown on save.
7. ~~**Canvas default**~~ — decided: `auto` (the model puts deliverables in the canvas); `off` keeps
   everything in the chat. `ask` is not built.
8. ~~**Project docs default mode**~~ — decided: `pinned`, with a warning above 25% of the window;
   `indexed` is not built (the library covers large document sets).

9. **Graph scope (M15)** — one knowledge graph per project, a global one, or both (project graphs
   that can link into a global one)? Proposed: per project, with the library's graph global.
10. **Entity types (M15)** — a fixed starter set (person, organization, place, concept, event,
    document) plus your own per project, or only what each project defines?
11. **"Perform graph" (M15–M16)** — graph queries (paths, neighbours), graph algorithms (centrality,
    communities), or answering from the graph (GraphRAG)? The plan has the first and the last.
12. **LLMWiki (M16)** — a specific tool to integrate, or the pattern of a model-kept linked wiki
    (as planned)?
13. **Code that runs on this machine (M19)** — is the browser sandbox (Pyodide) enough, or should
    models run code locally from the start, accepting the sandbox work it needs?
14. **"Find the best" (M21)** — the idea was cut off: the best model for a step, the best passages to
    pull, the best context policy for a project, or something else?
15. ~~**Workflow format (M22)**~~ — decided: YAML (`workflows/*.yaml`). A visual editor is still open.
16. **The agent's terminal (M22)** — built as a command box (your commands run in the folder, not
    interactive) and guardrails on the agent's commands rather than a sandbox. Open: a real terminal
    (PTY), and an OS sandbox (macOS sandbox-exec) for agents' commands.
