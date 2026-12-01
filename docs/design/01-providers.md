# 1. Endpoints (providers)

Part of the [design](../DESIGN.md).

## 1.1 Unified provider interface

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

## 1.2 Ollama (local)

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

## 1.3 Anthropic API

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

## 1.4 OpenAI API

Official `openai` SDK, Responses API, streaming.

- Models: `GET /v1/models`, merged with `models.yaml` for context windows and pricing (the list
  endpoint does not return them).
- Reasoning effort: `reasoning.effort`; reasoning summaries shown as thinking.
- Web search: built-in `web_search` tool where available; otherwise myllama's own search tool.
- Files: `input_file` / `input_image` content parts.
- Also usable for **any OpenAI-compatible server** (LM Studio, vLLM, OpenRouter, llama.cpp) by
  adding another `openai`-type provider with a different `baseUrl` (Chat Completions mode).

## 1.4a Mistral API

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

## 1.5 Claude Code, Codex and Mistral Vibe subscriptions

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

## 1.7 OpenAI-compatible endpoint for other apps (M26)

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

## 1.6 Effort / thinking mapping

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
