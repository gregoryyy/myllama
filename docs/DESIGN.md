# Design of myllama's capabilities

What each capability does, how it behaves and how it is built, one section per area (providers,
chat, search and research, library, tools, privacy, context, documents). The architecture is in
[ARCH.md](ARCH.md), the milestones and plans in [ROAD.md](ROAD.md), open questions in
[GAPS.md](GAPS.md), the idea in [IDEA.md](IDEA.md).

A local, single-user chat app that keeps the clean feel of the Ollama chat window and adds
multi-provider endpoints, a full chat UX, tools (files, web, deep research, RAG) and explicit
context management. Everything runs on `localhost`; state lives in `~/.myllama/`.

Status: implemented, revised 2026-11-29. Built: M1–M14, M18, M19 (v1), M20–M26 (M25 without images), M34 and M35 (ROAD.md §1), plus privacy
(pseudonymization and masking, §5.5a), Mistral (API and Vibe subscription, §3.4a, §3.5) and the
later changes listed in ROAD.md §1, such as per-chat library, answer details and starred answers.
Planned: M15–M17, M19 later steps (ROAD.md §2), M27 (ROAD.md §3) and M28–M33 and M36 (ROAD.md §4),
in the order of ROAD.md §5. For users: the
[User Guide](user-guide.md) describes what the app does and how it works; the
[README](../README.md) covers setup, and the [reference](reference.md) every setting and file.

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

**Non-goals**

- Multi-user / auth / remote hosting. The server binds to `127.0.0.1` only.
- Mobile UI.
- Forking the Ollama Go app. myllama is a standalone TypeScript app that reproduces the Ollama chat
  look (single column, model picker in the composer, minimal chrome) and talks to Ollama over its HTTP API.
  Ollama is MIT-licensed, so borrowing UI ideas or assets later is possible, but we do not depend on its internals.

Voice (dictation, read-aloud, conversation mode) is built, see §4.7. *Not built:* image generation
(planned, M25, ROAD.md §3).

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
| Delete / copy / create from Modelfile | `DELETE /api/delete`, `POST /api/copy`, `POST /api/create` |
| Load / unload a model | `POST /api/generate` with no prompt (load); the same with `keep_alive: 0` (unload) |
| Embeddings | `POST /api/embed` |
| Version | `GET /api/version` |

**Model management UI** (Settings → Local models): table of installed models (size, quant,
family, capabilities, last modified), running models with memory and an Unload button, Pull dialog
with streamed progress, Delete with confirm, Duplicate/Rename (copy + delete), "Create variant"
(Modelfile editor that preloads `/api/show` output, for e.g. a larger `num_ctx` or a custom system
prompt). Ollama 0.40 accepts only the structured `/api/create` body (`from`, `parameters`, `system`,
`template`, `messages`), so the editor's Modelfile text is parsed on the server. Pulls are
server-side jobs with progress over the live events stream; they survive closing the page and can
be cancelled. Per-model defaults (num_ctx, temperature, keep_alive) live in `models.yaml`.

Context window: Ollama's default `num_ctx` is often smaller than the model's trained maximum. The
adapter reads the maximum from `/api/show` (`model_info.*.context_length`), sends `options.num_ctx`
from the model's settings, and the context meter uses the `num_ctx` actually sent — otherwise the
meter lies and Ollama silently truncates.

**GGUF models from Hugging Face** (M25): "From Hugging Face" in Local models reads a repository's file
list from Hugging Face's API (`huggingface.co/api/models/<repo>?blobs=true`, metadata only), lists its
GGUF quantizations with their sizes and whether a vision projector (`mmproj`) comes along, and pulls
`hf.co/<repo>:<quant>` through Ollama like any model. Gated repositories are marked; Ollama can't pull
them without access.

*Not built:* library search in the pull dialog (Ollama has no public API for it), push; image models
(Ollama doesn't serve them over its API yet, ROAD.md M36).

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

### 3.4a Mistral API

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

### 3.5 Claude Code, Codex and Mistral Vibe subscriptions

These reuse the user's own logged-in CLI, so usage counts against their subscription instead of
API billing. Since M35 they are provider extensions in `extensions/optional/`, added by the user
at their own risk and run only after the user accepts the provider's terms (ARCH.md §2.1). They are **agents**, not plain completion endpoints, which changes a few things.

| | Claude Code | Codex |
|---|---|---|
| Integration | `@anthropic-ai/claude-agent-sdk` (`query()`), which drives the local `claude` binary and uses its login | `@openai/codex-sdk` (threads over the installed `codex` binary) |
| Detection | `claude` on PATH + logged in (`claude` status check) | `codex` on PATH + `codex login status` |
| Sessions | SDK session id stored on the conversation; resume per turn, in the same folder only | Codex thread id stored in provider state with a turn count; resume per turn only while no other answer has continued the thread (`threadAdvanced`) |
| Branch / retry / edit | fork the SDK session at that point where the SDK supports it; otherwise start a new session seeded with the transcript up to the branch point | threads can't fork: a new thread seeded with the transcript up to the branch point |
| Tools | **Chat mode** (default): built-in tools disabled, myllama tools exposed as an in-process MCP server. **Agent mode**: SDK's own tools (Read/Edit/Bash…) allowed, scoped to a chosen working directory, with myllama showing permission prompts | myllama tools through a host MCP server; sandbox `read-only` in chat mode; `workspace-write` (no network, `approvalPolicy: never`) in agent mode |
| Context | the agent manages its own window; myllama shows usage from the SDK's reported usage and disables myllama-side compaction (the agent compacts itself) | same |
| AGENTS.md | passed as system prompt append; in agent mode the CLI also reads `CLAUDE.md` / `AGENTS.md` in the working directory natively | Codex reads `AGENTS.md` natively in the working directory |

**Mistral Vibe** (`vibe.ts`, provider type `vibe`): the `vibe` CLI with the Mistral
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

**Claude Code.** Chat mode offers myllama's tools as an in-process MCP server (`hostMcp.ts`, an
`McpServer` with raw JSON schemas); the agent's calls come back to `chat/toolRunner.ts`'s
`runToolCall`, so policy, approval and the answer's tool rows are the same as for other models.
Agent mode is a per-conversation `agent` column (`{ cwd, approvals }`, migration v11): Claude Code
gets the `claude_code` tool preset and system prompt (myllama's appended), `settingSources:
["project"]`, `permissionMode` `default` or `acceptEdits`, and `canUseTool` asks myllama, which shows
the call (diff or command) with Allow / Deny, matched to the streamed `tool_use` by `toolUseID`. The
agent's tool set is cut to `Read`, `Edit`, `Write`, `Bash`, `Glob`, `Grep` (+ `WebSearch`/`WebFetch`
with web search): measured on Haiku, the first call's context went from 35.2k (the full `claude_code`
preset) to 9.0k, keeping Claude Code's own system prompt (a short custom prompt would save another
3k but lose its guidance). Its own tool calls are reported as `agent_tool` events (started on
`content_block_stop`, finished from the `tool_result`). Sessions carry the folder in provider state
and resume only in the same folder.

**Codex.** Codex gets the same host tools: `codex exec` only takes MCP servers by URL, so
`serveHostTools` runs the host MCP server over streamable HTTP on 127.0.0.1 (random port, secret
path, stateless) for the answer and passes it as `mcp_servers.myllama` with
`default_tools_approval_mode = "approve"` (Codex would otherwise ask, and with `approvalPolicy:
never` refuse); myllama's own policy approves each call. Codex's `mcp_tool_call` items for that
server aren't shown again. Models come from `codex debug models`; myllama's system prompt goes in as
`developer_instructions`. `codex exec` has no approval callback and no token deltas, so Codex rows
are reported after the fact and messages arrive whole.

Verified live: Claude agent mode (read, approved write, declined `rm`, resume after a server
restart) and Codex chat, follow-up, retry and agent edits.

**Terms caveat:** driving your own subscription from a personal local tool is a different case from
shipping a product that offers others a claude.ai / ChatGPT login. Check the current Anthropic and
OpenAI consumer terms before relying on this; the providers are off by default and enabled per-user.

### 3.7 OpenAI-compatible endpoint for other apps (M26)

The `openai` extension serves `GET /v1/models` and `POST /v1/chat/completions` in OpenAI's format at
`http://localhost:<port>/v1`, so an editor or a script uses myllama's models with its own key.

- **Apps and keys:** Settings → Other apps adds an app (a name, optionally a project) and shows its key
  (`mlk-…`) once; only its hash is kept. Removing the app stops the key at once.
- **A request** names a model by its myllama reference (`ollama:llama3.2:3b`, `claude-code:sonnet`), or
  `project/<id>/<ref>` for another project than the app's. It gets the project's system prompt
  (AGENTS.md and the project's prompt, before the app's own system message), the project's masking for
  that provider (placeholders out, real names back), the budgets (a used-up one answers 429), the
  model's options from models.yaml, and `temperature`, `max_tokens`, `reasoning_effort`. Images come as
  data URLs; the app's own tools pass through and come back as `tool_calls`. `stream: true` answers
  with SSE chunks and `[DONE]`, with usage at the end when `stream_options.include_usage` is set.
- **Usage** is recorded as kind `api` with the app's name (`usage_events.client`, migration v24) and
  counted per app in Settings → Other apps.

*Not built:* myllama's own tools for these requests (skills, the library, web search), the Responses
API, embeddings.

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

Ollama-style single column, plus a collapsible left sidebar and a right "context" panel opened from the ring in the composer.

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
│                │ [model ▾] [effort ▾] [tools ▾] [research]◔ ➤ │                │
└────────────────┴─────────────────────────────────────────────┴────────────────┘
```

When a document is open, the **canvas** (§7.2) takes the right-hand side (the chat narrows to a
column on the left), can be widened to a full-window overlay, or popped out into its own browser
window. The context drawer then moves to a tab inside the canvas header.

The sidebar has New chat, Projects (each opens on its chats, §6.3), chats by date, and at the
bottom Starred (§4.4), Library, Skills, Stats and Settings. The chat header carries the chat's own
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
- **Tools** — one menu with switches for Web search (with its "how"), Library (RAG, with folder
  scopes; the chat's setting with the project's default, §5.4), Calculator and each MCP server, plus
  each tool's run / ask / off policy. The button shows how many are on. Web search, Calculator and
  MCP choices are remembered per browser.
- **Research** — starts deep research (§5).
- **Context ring** — opens the context panel.
- **Project and system prompt** — set in the chat header, not the composer.
- **Attachments** — drag/drop, paste images, file picker (see §5.1).
- **Slash commands** — `/skill <name>`, `/compact [focus]`, `/system [text]` (edit the chat-level
  system prompt), `/canvas [title]`, `/remember <text>` (memory, §6.4a), `/workflow <name> key=value`
  and `/goal [--tokens N --minutes M --usd D] <goal>` (agents, ROAD.md §3 M22).
- **@-mentions** — for project documents (§7.3).

*Queue and steer.* While an answer runs, Enter queues the composer's text and ⌘↵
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

*Not built:* the slash commands `/model`, `/effort`, `/tools`, `/project`, `/research`, `/search`,
`/lib` and `/clear`; the `@file`, `@library/<folder>` and `@skill` mentions.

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
- **Compare** — the composer's Compare menu adds up to two models
  (`useCompare`, remembered per browser). A send then answers with the composer's model as usual;
  once its answer node exists, each other model answers as a retry of it (`POST /nodes/:id/retry`),
  streamed in parallel, so they are siblings in the tree. A message's siblings show in columns
  (`CompareGrid`); **Continue with this** switches the active leaf; when the comparison ends the
  composer model's answer stays active unless another was chosen. Any answer with versions can be
  shown side by side. Off with deep research and agent mode.
- **Voice** — dictation and read-aloud, see §4.7.
- **Star** — bookmarks the answer (`nodes.starred_at`, migration v18; `PUT /api/nodes/:id/star`). The
  sidebar's **Starred** page (`GET /api/ext/stars`) lists starred answers, newest star first, with the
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

### 4.7 Voice

*Dictation.* The composer's microphone (`DictateButton`, `useDictation`) records with
`MediaRecorder` (WebM/Opus; MP4 in Safari) and shows the time and a level ring; clicking again stops,
Escape discards. The recording goes to `POST /api/ext/voice/transcribe` (multipart `audio`, 50 MB at
most). `voice.ts` writes it to a temporary folder, converts it with ffmpeg to 16 kHz mono WAV and runs
`whisper-cli -nt -np -sns` with the configured language; markers such as `[BLANK_AUDIO]` are removed.
Transcriptions run one at a time (whisper uses every core). The model is `voice.model` in config.yaml,
else the largest `ggml-*.bin` in `~/.myllama/models`, `~/.cache/whisper` or Homebrew's share folder
(VAD models skipped); `*.en` models force English. `GET /api/ext/voice` says whether dictation can run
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

*Speech as a file (M25).* The voice extension's `text_to_speech` tool, offered while Kokoro can speak,
makes a WAV from text (voice from the language asked for, or the one named; speed 0.5–2) and keeps it
as an `audio` upload; the tool call carries it as a file and the answer plays it. Sound files a user
attaches are kept as audio and models are told they can't listen to them.

*Conversation mode (M24).* Speech detection runs in the browser; answers are read a sentence at a
time while they stream (system voices or Kokoro in the Python worker); talking over an answer steers
it. Silero VAD in whisper-cli skips silence. Details in ROAD.md §3.

*Not built:* cloud speech APIs.

---

## 5. Additional functionality

### 5.1 File upload and extraction pipeline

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

### 5.2 Web search

- Native search when the model has it (Anthropic `web_search_20260209`, OpenAI `web_search`) and the
  user hasn't forced the local backend.
- Otherwise a myllama `web_search` + `web_fetch` tool pair with pluggable backends: SearXNG (local,
  default for offline-friendly setups), Brave Search, Tavily, DuckDuckGo and Wikipedia.
- `web_fetch` is the server's own HTML-to-text (`packages/research/src/pages.ts`), locked down to
  public http(s) addresses with size, time and redirect limits.
- Results are rendered as numbered citations.

*Not built:* Exa and Ollama web search as backends, `trafilatura`/Readability extraction, a result
cache (URL → content, 24h).

### 5.3 Deep research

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

*Not built:* the research workspace's question tree (ROAD.md M17, second part), a separate (cheaper or
local) worker model, the automatic review pass.

### 5.4 RAG over a shared library folder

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

### 5.4a Knowledge graph from the library (M15)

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

### 5.5 Tool runtime and MCP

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

### 5.5a Pseudonymization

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

### 5.6 Routing and source verification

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

---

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
8. **History** — active path messages after the summary. An earlier answer's tool calls aren't
   repeated: one note in front counts them ("For this reply I used web_search 17 times…"). With a
   line per call (`[Tool: Searched the web for …]`), qwen3.8 sometimes wrote such lines as text
   instead of calling the tool, and cited sources it never fetched: 7 of 20 replays of one captured
   request, against 1 of 20 with the note and 0 of 15 with neither.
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
- **Switching model** shows a preview of the same context against the new model's window before
  you send, e.g. "fits: 41% of 1M" or "won't fit in 32k: compact or drop 12k".
- "View context" opens the exact assembled request (redacting API keys), with per-segment toggles to
  exclude something for the next turn.
- Counting: there are no local tokenizers. Each answer stores the heuristic size of what it was
  sent (chars/4, marked "≈"); the next estimate is that answer's reported input tokens
  (`prompt_eval_count` for Ollama, `usage.input_tokens` for the APIs) plus the heuristic growth
  since, scaled by a per-model ratio learned from consecutive sends, so fixed overhead such as chat
  templates or Claude Code's own prompt cancels out. A per-model offset covers the first send of a
  chat. Measured: within 2% from the third turn, 10-15% on a chat's first send. Ollama's window is
  read from `/api/ps` (the context the model was actually loaded with). For Claude Code, a resumed
  session also holds the previous answer's thinking, which is added to the growth.
- A calibrated total is split into myllama's segments, scaled only within 0.8-1.25 (tokenizer
  differences), and a `provider` segment for the rest (Claude Code's or Codex's own prompt and
  tools, chat templates), so that overhead isn't shown as part of the system prompt.
  Usage carries `contextTokens`, the first model call's input: Claude Code's from the first
  `message_start`, Codex's only when it made one call (`null` otherwise). Anchors and calibration
  use it, since `inputTokens` sums every call of an agent run or tool loop; agent mode calibrates
  under `<ref>#agent`. Migration v13 cleared the Claude Code / Codex calibrations learned before.

### 6.3 Projects and modular prompts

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

The project page: `/p/:id` opens on the project's chats, newest first, with a search box once there
are more than 8, a line saying what new chats start with (model, effort, the privacy switches; it
links to the settings) and **New chat**. `/p/:id/settings` holds the name and description, defaults
for new chats (model, effort, mask names, mask identifiers), the prompts (`AGENTS.md` and modules in
the editor), project documents and **Delete project** (the folder moves to `~/.myllama/.trash/`; its
chats stay, outside the project). A new project and the chat header's project menu open the
settings; the sidebar opens the chats.

### 6.4 Skills

- A skill is a folder with `SKILL.md` (frontmatter `name`, `description`) plus optional resources,
  the same format as Anthropic Agent Skills / Claude Code skills, so existing skills can be reused.
- Sources: `~/.myllama/skills`, `projects/<id>/skills` (that project's chats only) and, only when
  turned on, `~/.claude/skills` (`config.yaml` `skills.claude`: `off` by default, `top`, or `all` for
  the nested synced skills). The first name wins in that order; the folders are watched.
- **Indexing**: `skills.ts` reads frontmatter only, at startup and on change, and builds the skills
  index (name, description, path, token size). Only this index goes into the context, as a system
  segment ("Skills index" in the meter).
- **Loading**: tool-calling models get `load_skill` and `read_skill_file` (text files inside the
  skill folder only, realpath-checked; absolute and `~/` paths that point inside it are accepted,
  since skills often name their files that way). The user can force-load with `/skill name` at the
  start of a message; it is expanded when the context is assembled, so it stays in history.
- Other models, including the Claude subscription, are told to reply `LOAD_SKILL: name` /
  `READ_SKILL_FILE: name path`: the loop holds back the start of each round while it could still be
  such a line, then answers it as a user turn and runs another round (counted against the 8-round
  cap), recording it like a tool call.
- myllama's skills are its own: Claude Code's would bring the user's coding tooling into every chat,
  so the Skills page imports them instead (`POST /api/skills/import` copies the folder into
  `~/.myllama/skills` without dot files, caches or symlinks; `read_skill_file` maps a path into
  another copy of the skill folder, such as the Claude Code one it came from, onto the copy).
- Skills page: list, search, switches, token size, last used. Switches live in `config.yaml`
  `skills.disabled` (global, not per project); uses are counted in `skill_usage` (migration v10).
- Verified: `spec-gist` from `~/.claude/skills`, unchanged, loaded and followed with its lens files
  by qwen3.6 (tools) and by Haiku on the subscription (`LOAD_SKILL`).

### 6.4a Memory

`memory.ts`: `~/.myllama/memory.md` (all chats) and `projects/<id>/memory.md` (that project's chats),
one memory per line, HTML comments ignored. When `memory.enabled` (default on), `ContextService`
adds a `memory` segment after the skills index ("# Memory" with "About the user" and "This project"),
so the meter shows it and prompt caching keeps it in the stable prefix. Models that call tools get a
local `remember` tool (`{fact, scope: all | project}`, policy `auto`, real values even when masked);
`/remember text` in the composer and `POST /api/ext/memory` add a line; the editor opens both files
(Settings → Memory, project settings). Lines are de-duplicated case-insensitively.

*Not built:* memory from past chats without being asked (ChatGPT's "reference chat history"), and a
per-chat switch.

### 6.5 Compaction

- **Auto**: when the assembled context would exceed `compaction.threshold` (default 80% of the
  usable window after output reserve), compact before sending.
- **Manual**: `/compact [focus instructions]` or the "Compact now" button.
- **How**: a summarizer model (configurable; default a fast local or cheap model) receives the
  history up to a cut point (keeping the last N turns verbatim, default 4) and produces a structured
  summary (goals, decisions, facts, open questions, files referenced). The summary becomes a
  `summary` node in the tree; the original nodes are kept and remain viewable/searchable, so
  compaction is non-destructive and branches made before it are unaffected.
- For Claude Code / Codex the agent compacts itself and myllama only shows it.
- The meter shows before/after; a "compacted here" divider in the chat can be expanded.
- The summary node is a child of the last summarized node (never on a visible
  path); a path uses the newest summary whose cut lies on it, so editing above the cut sends the full
  history again. Repeated compactions fold the previous summary in. Histories larger than the
  summarizer's window are summarized in chunks. A Claude Code session started before the compaction
  is not resumed (it still holds the full history).

*Not built:* provider-native compaction (Anthropic server-side, beta).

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
before a send that would exceed one (using the pre-send estimate). Budgets live in `config.yaml`
under `budgets:` and are edited on the Stats page; research runs stop at their own cost budget
(§5.3) and at a used-up Stats budget.

Statistics are stored only in the local database and never leave the machine.

**Details.** Costs are computed when a call is recorded (`packages/stats/src/pricing.ts`: built-in Claude API list
prices including cache read/write rates and Haiku 5.5's long-prompt tier, or `models.yaml` pricing);
API calls recorded before a price was known are priced once at startup. Chat calls store their
context composition (`segments`, scaled to the measured total) for the growth chart. Project is
taken from the chat at query time, so moving a chat moves its usage. "Per-branch totals" are shown
as this path, the whole chat, and chats branched from it.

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
- Markdown source is the single source of truth, so files stay clean for git and other tools.
  There is no WYSIWYG mode; adding one (Milkdown/TipTap) is an open question (GAPS.md).

### 7.2 Canvas for generated documents

Long-form outputs (reports, specs, letters, code files, diagrams, HTML pages) live in a canvas
next to the chat instead of scrolling away in the stream. Both you and the model can edit them,
and every change is a version.

**How a document gets into the canvas**

- The model wraps a standalone deliverable in `<document title="…" type="…">…</document>`. All
  models use this tag convention, tools or not: when `canvas.auto` is `auto` (the default; the
  other value is `off`) the system prompt describes `<document title type>`, `<document id base>`
  (full rewrite) and `<edit document base><find/><replace/></edit>`. A streaming parser
  (`packages/documents/src/docstream.ts`) splits them from the chat text as the answer streams.
  Deep research reports (§5.3) always open in the canvas.
- You click **Open in canvas** on a message or code block, run `/canvas [title]`, or create a new document.

**Types:** markdown, code (any language, Shiki-highlighted), mermaid, HTML (previewed in a sandboxed
iframe: `sandbox="allow-scripts"` without same-origin, strict CSP, no network by default), CSV
(grid view), SVG, and notebook (the notebook extension, M19).

**Notebooks** (M19). A notebook is Markdown whose ```python fences are code cells, so models write
and edit it like any document; the extension adds its description to the canvas instructions (the
`context` hook's `canvasTypes`). The canvas shows it with a Run button per cell, **Run all** (in
order, stopping at the first error) and **Restart**. Cells run with Pyodide (pinned version, loaded
from cdn.jsdelivr.net at first use and cached by the browser) in a Web Worker inside a hidden iframe
sandboxed without same-origin; its CSP allows the CDN and nothing else, so a cell can't reach
myllama's API, other sites or the computer's files. The chat's attached files are read by the app
and handed in at `/data/<name>`. Variables carry over between cells while the page is open. A cell
shows its printed output, the value of its last expression (a DataFrame as a table of up to 200
rows), its matplotlib figures (PNG) and errors with the cell's own lines. Outputs are saved per
version (`notebook_outputs`, the extension's own table); a cell whose code is unchanged from another
version shows that run, marked, until it runs again. Export gives the Markdown (`.md`).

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

**Model edits.** `<edit document base><find/><replace/></edit>` blocks give targeted find/replace
edits for long documents; `<document id base>` is a full rewrite, for when most of it changes. Each
block becomes a version tied to the answer's node, and changes stream into the canvas live. Several
edits to one document in one answer make one version. Edits apply to the version on the answer's
branch; finds that don't match exactly once are reported, not retried. The chat shows a compact
card ("Edited *Q3 market report* → v4, 3 changes", click to see the diff).

**Your edits.** Direct edits are saved as `author: user` versions (squashed while you type, one
version per editing session; each carries the leaf it was made on). On the next turn, open
documents go into the context as an "Open documents" segment with id, version and current text,
plus a short note of what you changed since the model last saw it. They go in front of the current
user message, not in the system prompt, so they never stay in the history; earlier answers show as
short notes ("Wrote the document … v1").

**Selection actions.** Select text in the preview or editor → **Ask** (quotes the selection into the
composer), **Edit with instruction** (model returns an edit limited to that range, shown as a diff),
**Explain**.

**Export:** Markdown, self-contained HTML, DOCX via Pandoc (needs Pandoc installed), PDF by printing
the HTML, code as a file with the right extension; Copy as markdown or rich text.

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

*Not built:* the model seeing a notebook's outputs, library files or allowed URLs handed in to a
notebook, a local copy of Pyodide (offline), the `run_python` tool and background scripts (ROAD.md
M19, later); `create_document` / `update_document` as tools (with a `baseVersion` check that returns
the current text), an "ask" value for `canvas.auto`.

### 7.3 Project documents

Projects hold documents as well as prompts: reference material, drafts, outputs to keep.

**Adding documents**

- Drag files onto the project page or its Docs panel, or use the file picker.
- **Save to project** from the canvas or any assistant message.
- **Add to project** on an attachment chip in a chat.
- **Link from the library:** pick library files; they are referenced, not copied, and stay in sync.
- **New document:** opens the editor (§7.1) on a new `.md` file.

**Storage.** Everything lives in `projects/<slug>/docs/`. Markdown documents are `.md` files with
frontmatter (`title`, `context`, `source`, `document`); other text files keep their settings in
`project.yaml` under `docs:`. Only text files can be added. Files dropped into `docs/` from Finder
appear automatically.

**Context mode per document**

| Mode | Behaviour |
|---|---|
| `pinned` (default) | full text in every turn of every chat in the project (warns when pinned docs exceed 25% of the default model's window) |
| `manual` | only when @-mentioned in a message |
| `off` | kept in the project, never sent |

**Project page:** a documents table (name, type, size, tokens, context mode, last edited, source
chat), with Open in editor / Open in canvas, bulk mode changes, and a summary bar of pinned tokens
against the default model's context window.

*Not built:* PDF and Word files as project documents (needs file extraction), library links
(`docs.links`), the `indexed` context mode (`project_search` and automatic retrieval), and the
model-initiated `save_to_project` tool.

---

## Elsewhere

- **Architecture** (stack, layout, packages, structure, configuration, API): [ARCH.md](ARCH.md).
- **Milestones and roadmap:** [ROAD.md](ROAD.md).
- **Open design questions,** with answers and assumptions: [GAPS.md](GAPS.md).
- **Why myllama exists:** [IDEA.md](IDEA.md); **what each version brought:** [RELEASE.md](RELEASE.md).
