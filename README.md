# myllama

A local chat app for Ollama (and, in later milestones, Anthropic, OpenAI, Claude Code and Codex).
See [DESIGN.md](DESIGN.md) for the full design and milestones.

**Status: milestones M1–M2.** You can chat with local Ollama models, with streamed markdown (code,
math, tables, mermaid), thinking output, a model picker, saved chat history and per-call token usage.
Every message can be copied; your messages can be edited, answers retried (with the same or another
model) or branched into a new chat, and ‹ 1/3 › arrows switch between versions.

## Requirements

- Node 24 or newer (uses the built-in `node:sqlite`)
- pnpm
- Ollama running locally (`ollama serve` or the Ollama app), with at least one chat model pulled

## Run

```bash
pnpm install
pnpm dev        # server on 127.0.0.1:7331, UI on http://127.0.0.1:5173
```

or build once and serve everything from the server:

```bash
pnpm start      # http://127.0.0.1:7331
```

Other commands: `pnpm test` (unit tests), `pnpm typecheck`.

## Data and config

Everything lives in `~/.myllama/` (override with `MYLLAMA_HOME`):

- `data/myllama.db` — chats (as a message tree) and usage events. Created on first start.
- `AGENTS.md` — optional global system prompt, sent with every chat.
- `config.yaml` (`server.port`, `defaults.model`), `providers.yaml` (`providers.ollama.baseUrl`),
  `models.yaml` (`overrides.<ref>.numCtx / keepAlive / temperature`) — all optional. M1 reads only
  these keys; see `config.example/` for the full planned layout.

Environment: `OLLAMA_HOST` (default `http://127.0.0.1:11434`), `MYLLAMA_PORT`, `MYLLAMA_WEB_PORT`.

The server listens on `127.0.0.1` only and rejects requests whose `Host` or `Origin` isn't loopback.

## Layout

```
apps/server         Hono server: SQLite store, SSE chat endpoint, usage events
apps/web            React UI: sidebar, chat, composer, model picker (⌘K)
packages/core       shared types (provider interface, chat events, conversation tree, usage)
packages/providers  provider adapters (Ollama so far)
packages/markdown   streaming-safe markdown renderer (Shiki, KaTeX, Mermaid)
config.example      sample ~/.myllama files
```

## How versions and branches behave

- **Edit** adds a new version of your message and answers it with the model selected in the composer.
- **Retry** adds a new version of the answer; the ⌄ next to it retries with another model. Neither
  changes the composer's model.
- Switching to another version shows that version's most recent continuation.
- **Branch** opens a new chat whose history is the conversation up to that answer. The history is
  shared with the original, not copied. Deleting the original hides it; it is removed for good once
  no branch uses it any more.

## Known limits

- Only one answer streams at a time.
- Chat titles are the first line of the first message (model-generated titles come later).
- Ollama's context length is whatever Ollama defaults to unless `numCtx` is set in `models.yaml`.
- Inline `$…$` math is on; a price like "$5 and $10" can be read as math.
