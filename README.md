# myllama

A local chat app for Ollama, your Claude, Codex and Mistral subscriptions (through Claude Code, the
Codex CLI and Mistral Vibe), the Anthropic, OpenAI and Mistral APIs, and OpenAI-compatible servers. Everything runs on this machine; state lives in
`~/.myllama/`. The [User Guide](docs/user-guide.md) describes what it does and how it works;
The documents in [docs/](docs): [IDEA.md](docs/IDEA.md) (why), [SDLC.md](docs/SDLC.md) (how it's developed), [ARCH.md](docs/ARCH.md) (how it's built),
[DESIGN.md](docs/DESIGN.md) (how each capability works), [ROAD.md](docs/ROAD.md) (milestones and plans),
[GAPS.md](docs/GAPS.md) (design questions), [research/](docs/research/README.md) (research questions, notes and literature), [SEC.md](docs/SEC.md) (security), [RELEASE.md](docs/RELEASE.md) (release notes) and
[static-analysis.md](docs/static-analysis.md); [extensions.md](docs/extensions.md) describes the extension mechanism and lists the extensions.

## Goals

[docs/IDEA.md](docs/IDEA.md) explains the idea behind myllama and these goals.

1. **General goal:** find the most reliable way to build software that needs a minimum of human
   input for a maximum of control.
2. **Kicking the tires of Claude Code's unofficial "2.0" approach:** judge the quality of vibe coding
   now that the capabilities of model and harness seem to have improved a lot.
3. **Comparison with my earlier approach** in VS Code: Claude and Codex with adversarial review by a
   co-agent, and a structured set of files: ROAD, GAPS and TODO, plus DONE and ASSR. They track
   requirements, milestone goals with their assumptions and questions, and a detailed log of
   implementation notes, deviations and insights the agent can learn from.
   - The VS Code approach delivers product increments as pull requests, with sometimes up to 10
     features developed in parallel. The current vibe-coding approach works in one straight line of
     commits.
   - That setup lets me pin context to individual tasks, but the overall context still bleeds into
     the task at hand.
   - It is an evolutionary step towards an OrgFab-like steering structure. It leaves out the logic
     constraints, assuming that steering LLM tasks through context is reliable when the context is
     small enough and sharply defined.
4. **Input to OrgFab Gist and Gate,** which distill an AI-generated codebase and validate it against
   a representation of its requirements and constraints, or against its formal variant, the OrgFab
   digital twin.
5. **Research on small language models,** run through the API: how reliable and predictable local
   models can be made (Q1), which memory and context structures keep them focused (Q2), and how
   relation structures are built from the documents in scope (Q3). See
   [IDEA.md](docs/IDEA.md#2-the-research).

## What it does

**Status: milestones M1–M14, M18, M19 (v1), M20–M26 (M25 without images), M34 and M35 in [ROAD.md](docs/ROAD.md) are built; M15–M17, the rest of M19, M27–M33 and M36 are planned (see [Roadmap](#roadmap)).**
What it does:

- **Chat** with any of those models and switch between them mid-chat. Answers stream as markdown
  (code, math, tables, mermaid) with visible thinking; messages can be edited, retried (with the same
  or another model) or branched, with ‹ 1/3 › arrows between versions.
- **Projects** with their own prompts and documents, a chat-level system prompt, and a **context
  meter** that shows what goes into each request, with compaction when a chat gets long.
- **Canvas** for documents the model writes or edits (versions, diffs, export).
- **Web search** with citations, **deep research** that runs as a background job and writes a cited
  report into the canvas, and a **library** of your own folders searched by meaning and keyword, cited
  by file and page.
- **Files** (PDF, Office, images) attached to messages, **tools** with per-call approval,
  **skills** in the Claude Code format, and **MCP servers**.
- **Privacy masking** for online models: names on your list, names found on this computer (GLiNER or
  a local model) and identifiers such as emails and IBANs become placeholders, and answers come back
  with the real values.
- **Memory** across chats, **search** across chats, **starred** answers, **highlights and notes** with tags, **side-by-side** model
  comparison, and **queue or steer** messages while an answer runs.
- **Voice**: dictate messages (transcribed on this computer with whisper.cpp), have answers read
  aloud (system voices or Kokoro's neural voices, both local), or **talk** hands-free: speak, pause,
  hear the answer while it's written, and talk over it to steer it.
- **Agent mode**: Claude, Codex or Mistral Vibe works in a folder you pick, with edits and commands shown (and, for
  Claude, approved) in the answer.
- **Local models**: pull, inspect and manage Ollama models. **Stats**: tokens, cost, speed and
  budgets per model, project and chat.

## Requirements

- Node 24 or newer (uses the built-in `node:sqlite`)
- pnpm
- At least one of: Ollama running locally with a chat model pulled, Claude Code logged in with a
  Claude plan (`claude`), the Codex CLI logged in with a ChatGPT plan (`codex login`), Mistral Vibe
  signed in with a Mistral account (`vibe`) (these three as extensions, at your own risk), an Anthropic, OpenAI or Mistral API key, or an
  OpenAI-compatible server (LM Studio, vLLM, llama.cpp…)
- Optional: whisper.cpp and ffmpeg for dictation (`brew install whisper-cpp ffmpeg`, plus a
  `ggml-*.bin` model in `~/.myllama/models` or `~/.cache/whisper`)
- Optional: [uv](https://docs.astral.sh/uv/) for the Python extraction service (better PDF tables,
  Office files, OCR); without it a built-in fallback reads PDFs and Word files. It reads PDFs with
  pdfplumber; `just extension add pymupdf` switches it to PyMuPDF (faster, AGPL-3.0, your choice).

## Run

Commands come as a [justfile](justfile) ([just](https://just.systems), `brew install just`); `just`
lists them. Each Node task is also a pnpm script, so `pnpm install`, `pnpm dev`, `pnpm test` work too.

```bash
just setup      # checks Node and pnpm, installs, lists the optional tools found
just dev        # server on 127.0.0.1:7331, UI on http://127.0.0.1:5173 (data in ~/.myllama)
```

The server opens myllama in your default browser when it starts, already signed in; a browser that
isn't signed in shows a **Sign in** button. Signing in keeps other programs on the computer off
myllama's own API (SEC.md). `server.openBrowser: false` in config.yaml (or `MYLLAMA_OPEN_BROWSER=off`)
stops the browser opening, `security.launchToken: false` turns sign-in off, and `just open` prints and
opens the sign-in link for another browser.

or build once and serve everything from the server:

```bash
just start      # http://127.0.0.1:7331
```

| Command | What it does |
|---|---|
| `just check` | type check, tests (including the static-analysis limits) and `just unslop`; run it before a commit |
| `just unslop [FILES]` | flag slop in the docs: "label: tagline" headings and stock phrases (rules in `.claude/skills/unslop/SKILL.md`) |
| `just test [FILES]` | the tests, or only some, e.g. `just test apps/backend/src/voice.test.ts` |
| `just typecheck` | type check every package |
| `just metrics` | complexity, sizes, package dependencies and import cycles ([docs/static-analysis.md](docs/static-analysis.md)) |
| `just instance test 30` | a separate myllama with its own data folder (`.instances/test`) and ports (server 7361, UI 5203), so testing never touches `~/.myllama`; `just instance-reset test` clears it |
| `just worker [EXTRAS]` | install the Python worker: `just worker` for OCR, `just worker ocr ner tts` adds GLiNER and Kokoro |
| `just searxng-up` / `just searxng-down` | local web search in Docker (http://127.0.0.1:8888) |
| `just pdfs [PATHS]` | a PDF next to each Markdown document (`docs/user-guide.md.pdf`…), with pandoc and headless Chrome; `just pdf FILE` for one, `just clean` removes them (needs `brew install pandoc`) |
| `just versions` | the version tags with their messages |
| `just release X.Y.Z "message"` | tag main as vX.Y.Z and push the tag, after checking that main is clean, pushed and has a `## vX.Y.Z` entry in [docs/RELEASE.md](docs/RELEASE.md) |

## Data and config

Everything lives in `~/.myllama/` (override with `MYLLAMA_HOME`):

- `data/myllama.db` — chats (as a message tree), usage events, editor history, canvas documents, the
  library index and research jobs. Created on first start.
- `data/files/` — attached files (stored once per content) and extracted text; `data/research/` —
  notes and sources of deep research runs.
- `AGENTS.md` — optional global system prompt, sent with every chat (Settings → Prompt).
- `projects/<id>/` — one folder per project: `project.yaml`, `AGENTS.md`, `prompts/*.md`, `skills/` (see below).
- `skills/<name>/SKILL.md` — your own skills (see Skills).
- `mcp.yaml` — MCP servers, in the same shape as Claude Desktop's `mcpServers` (see MCP servers).
- `pseudonyms.yaml` — names to replace before text goes to online models (see Privacy).
- `rules.yaml` — rules myllama enforces around every chat turn (see Rules); a project's
  `rules.yaml` applies to its chats.
- `apis.yaml` — APIs whose operations become tools (see API tools).
- `workflows/*.yaml` — workflows (see Agent mode → Workflows); a project's `workflows/` for its chats.
- `memory.md` — what every chat is told about you (see Memory and search); a project's
  `memory.md` is for its chats.
- `config.yaml` — `server.port`, `defaults.model`, `defaults.effort`, `defaults.maxOutputTokens`,
  `user.name`, `compaction.*`, `canvas.auto`, `extraction.*`, `tools` (approval per tool), `library.*`,
  `skills.*`, `research.*`, `budgets`.
- `providers.yaml` — per provider: `type` (ollama | anthropic | openai | mistral | claude-code | codex | vibe),
  `enabled`, `baseUrl`, `apiKey` (a reference such as `${keychain:anthropic}` or `${env:MY_KEY}`), `api`
  (responses | chat), `refusalFallbacks`, `promptCaching`, `binary` (claude-code, codex, vibe),
  `models` and `contextWindow` (vibe). Ollama, Anthropic, OpenAI, Mistral, Claude (subscription),
  Codex (subscription) and Mistral Vibe (subscription) are built in; entries here override them or add
  OpenAI-compatible servers.
- `models.yaml` — `overrides.<provider:model>`: `numCtx`, `keepAlive`, `contextWindow`,
  `maxOutputTokens`, `temperature`, `effortLevels`, `pricing`.

All three files are optional and can be edited in **Settings** or by hand; either way the other side
updates live. Settings keeps your comments and any sections it doesn't know (e.g. `search:`). A file
with an error is not applied — the last valid version stays in use and Settings shows the error.
See `config.example/` for an annotated example of each file.

**API keys** go in Settings → Providers. They are stored in the macOS Keychain (service `myllama`)
and `providers.yaml` only holds the reference; keys are never sent to the browser.
`ANTHROPIC_API_KEY` / `OPENAI_API_KEY` work as a fallback. Without a usable keychain — or with
`MYLLAMA_SECRETS=file` — keys go to `~/.myllama/secrets.env` (mode 600) instead.

Environment: `OLLAMA_HOST` (default `http://127.0.0.1:11434`), `MYLLAMA_PORT`, `MYLLAMA_WEB_PORT`,
`MYLLAMA_HOME`, `MYLLAMA_SECRETS=file`.

## Web search

Turn on **Web search** in the composer's **Tools** menu. The answer cites numbered sources as [1],
[2]… and shows a collapsible source list. Below the switch you choose *how* it searches; options a
model can't use are hidden, and the choice is remembered:

- **The model's own search** (Claude and OpenAI models): Claude's or OpenAI's `web_search` tool. The
  model searches as often as it needs. The provider bills it per search.
- **The model searches with your provider** (models that can call tools): the model calls
  `web_search` and `web_fetch` itself, with the provider set in Settings → Search.
- **Search first, then answer**: myllama searches with your message before the model answers. This
  works with every model, including small local ones without tool calling. Retrying the answer
  searches again.

With a **Claude subscription** model (Claude Code provider), native search uses Claude Code's
WebSearch and WebFetch tools, so it counts against your Pro/Max plan instead of API billing. These two
are the only Claude Code tools myllama ever enables; file, shell and MCP tools stay off.

Settings → Search picks the provider: SearXNG (self-hosted, see `services/searxng/`), Brave or
Tavily (API key, stored like provider keys), DuckDuckGo or Wikipedia. Auto mode tries them in that
order and falls back on failure. DuckDuckGo often blocks scripted requests and Wikipedia isn't
general web search, so set up SearXNG or a Brave/Tavily key for good results.

## Subscription providers (at your own risk)

Claude Code, Codex and Mistral Vibe let myllama use a plan you already pay for, through that
provider's agent on this machine. **They are extensions, not part of the core, and are off until you
add them.** Each provider's terms decide whether using a plan this way is allowed; Anthropic's restrict
using Claude plan credentials in other products. Using one is between you and that provider
(`extensions/optional/README.md`).

```bash
just extension add claude-code    # or codex, vibe; then restart myllama
```

Settings → Providers then shows the provider's terms and what the extension uses, and asks you to
accept them before it runs. `just extension remove <name>` takes it out again.

## Claude subscription

Pick a model under **Claude (subscription)** in the model picker to chat with Claude on your claude.ai
Pro or Max plan instead of an API key. It runs through the Claude Agent SDK and uses your Claude Code
login, so log in once with `claude` in a terminal. Answers count toward your plan's usage limits; usage
is recorded as "subscription" with no dollar cost. API-key environment variables are removed for this
provider so it never falls back to API billing.

- **In a chat:** Claude Code's own tools, MCP servers, skills and your settings/CLAUDE.md are switched
  off, and myllama's system prompt replaces Claude Code's. myllama's tools (library, skills, calculator,
  your MCP servers, web search) are offered instead, through an in-process MCP server, with the same
  approvals as for other models.
- **Agent mode:** see below.
- **History:** each answer is a Claude Code session forked from the previous answer's, so follow-ups,
  edits, retries and branches resume exactly the right history and keep Claude's earlier reasoning.
  When the previous answer came from another model, the history is sent as a transcript instead.
- Sessions are stored by Claude Code under `~/.claude/projects/` in a folder for `~/.myllama/claude-code`,
  separate from your own projects.
- Added with `just extension add claude-code`, at your own risk (above). It runs your installed `claude`
  when one is on the PATH, else the SDK's bundled copy; `providers.yaml` →
  `claude-code: { binary: /path/to/claude }` picks another.

## Codex subscription

Pick a model under **Codex (subscription)** to chat with OpenAI's Codex on your ChatGPT plan. Install it with
`npm install -g @openai/codex` and log in once with `codex login`. It runs through the Codex SDK with
your `codex` binary; API-key variables are removed so it never bills an API key, and usage is recorded
as "subscription".

- **In a chat:** a read-only sandbox in an empty folder (`~/.myllama/codex`), with myllama's system
  prompt as Codex's developer instructions. Models and effort levels come from `codex debug models`.
- **History:** each path has a Codex thread. A follow-up resumes the thread; a retry, edit or branch
  can't fork a Codex thread, so it starts a new one with the history as a transcript.
- **myllama's tools** (library, skills, calculator, web search, your MCP servers) work as they do for
  Claude: Codex only connects to MCP servers by URL, so for each answer myllama serves the tools on a
  private loopback address (random port and path, closed when the answer ends). Each call is approved
  by myllama under that tool's policy and shows in the answer.
- `providers.yaml` → `codex: { binary: /path/to/codex }` picks the binary.

## Mistral

**Mistral** (API): paste a key from console.mistral.ai in Settings → Providers. Models come from
Mistral's model list (each model once, under its `-latest` name), with their context length, vision,
tools and reasoning; Effort sets `reasoning_effort` on reasoning models, and their thinking shows like
other models'. Set the base URL to `https://api.eu.mistral.ai` for the EU endpoint. Prices aren't built
in: add them in `models.yaml` (`overrides.<mistral:model>.pricing`) to see costs in Stats.

**Mistral Vibe** (subscription): install Mistral's coding CLI with
`uv tool install --python 3.14 mistral-vibe` and run `vibe` once to sign in with your Mistral account;
answers then count toward your Le Chat Pro or Team plan. `MISTRAL_API_KEY` is removed from its
environment so it never bills the API.

- **Models:** `default` is Vibe's own choice; add aliases under `vibe: { models: [...] }` in
  providers.yaml (`mistral-medium-3.5` is listed by default). Effort sets Vibe's thinking level.
- **In a chat:** Vibe's own tools are off and myllama's tools (library, skills, your MCP servers) are
  offered through Vibe's agent socket, a private Unix socket for each answer. The answer arrives in one
  piece when Vibe is done (no token stream or visible thinking).
- **History:** a follow-up continues Vibe's session; a retry, edit or branch starts a new one with the
  history as a transcript.
- **Agent mode** works in the chat's folder, but Vibe can't ask while it runs: with *ask*, calls that need
  approval (edits, most commands) are denied and listed at the end of the answer; *accept edits* lets
  file edits through.
- Built and tested against Vibe 3.1.5's documented headless mode with a stand-in `vibe`; not yet tried
  with a signed-in Vibe. The agent socket is marked experimental by Mistral.

## Agent mode

The **Agent** control in a chat's header lets Claude (subscription), Codex or Mistral Vibe work in a folder you pick
(type a path, **Choose…** for the macOS folder dialog, or a recent folder). The folder's `CLAUDE.md` /
`AGENTS.md` and project settings apply, and the composer says where it's working.

- **Claude** uses Claude Code's prompt and its core tools: Read, Edit, Write, Bash, Glob and Grep
  (plus web search and fetch when web search is on). Its other tools (subagents, notebooks, to-do
  lists) are left out: their definitions cost about 26k tokens on every call. Reading and read-only
  commands run; edits and other commands show in the answer with **Allow / Deny**, as a diff or the
  command line, before they run. *Accept edits, ask before commands* lets edits through.
- **Codex** has no per-command approval in `codex exec`: it runs in its `workspace-write` sandbox, which
  can only change files inside the folder and has no network. Each command and file change shows in the
  answer as it happens.
- **Mistral Vibe** can't ask while it runs; see Mistral above.
- **Any other model that calls tools** (local models, the APIs) gets myllama's workspace tools in the
  folder: `list_files`, `read_file`, `search_files` run by themselves; `write_file`, `edit_file` (shown
  as a diff) and `run_command` ask first. An agent answer may take up to 40 rounds of tool calls.
- **Files** in the header opens the **workspace pane**: the folder's files (click one to read it), the
  agent's commands with their output, and a box to run your own commands there (up to 120 s each;
  not an interactive terminal).
- **Sub-agents:** `delegate` hands one step to a helper with its own context; `delegate_each` runs the
  same task once per item ("summarize each of these 50 files"), three at a time, and returns each
  result (also kept in the chat's scratch store).
- **Goals:** `/goal fix the failing tests` (optionally `--minutes 10 --tokens 50000 --usd 1`) makes the
  model keep working with its tools until it's done or the budget is used up, and say "Goal reached."
  or "Goal not reached." with what's left.
- **Guardrails** (config.yaml `guardrails`, Settings → General): agents stay in the working folder
  (plus `folders` you add): file paths and commands that reach outside it (absolute paths, `~`,
  `cd ..`) are blocked, for myllama's tools and Claude's own tools (through Claude Code's PreToolUse
  hook). Commands matching `commands.deny` never run (built in: `sudo`, `rm -rf /`, piping into `sh`…);
  `commands.allow`, when set, is the only list allowed. `hosts.allow` / `hosts.deny` limit fetching and
  APIs. `budget` (tokens, minutes, dollars per answer) stops an answer that runs too long. Every block
  shows as a "Guardrail" row. Codex and Vibe have no per-call hook: Codex's sandbox is its boundary.

### Workflows

A workflow is a YAML file in `~/.myllama/workflows/` (or a project's `workflows/`): inputs and steps
that run the same way every time. A step calls a tool with arguments, or gives a prompt to a helper
(temperature 0, the reading tools unless it says otherwise); either can run once per item of an
earlier step's output (`each:`). `/workflow summarize-folder folder=contracts` runs one; the composer
suggests them. Each step is a row in the answer, the last step's output is the answer, and the run is
recorded with the answer's details. `config.example/workflows/summarize-folder.yaml` is an example.
- Sessions resume per folder; changing the folder starts a fresh session with the history as a
  transcript. Claude's agent sessions are stored by Claude Code with that folder's own sessions.
- Agent mode is per chat and kept on branches; turn it off in the same menu.

## Deep research

Turn on **Research** in the composer for questions that need more than one search. The selected
model plans 3–5 sub-questions, researches them in parallel, and writes a report with numbered
citations. The report opens in the **canvas** (with its sources listed at the end); the answer in the
chat is its short direct answer, with the same citations. A card above the answer shows each step
live, what it has cost, and **Stop**.

- **A background job:** a run keeps going if you close the tab or switch chats; open the chat again
  to follow it. It saves its progress after the plan and after every sub-question.
- **Resume:** a stopped run, one that hit a budget, or one the server was restarted in the middle of
  continues from where it got to, without redoing finished sub-questions. After a restart this
  happens on its own; otherwise press **Resume** (or **Continue research** after a budget). A resumed
  run writes a new version of the same report.
- **Plan review:** with `research.reviewPlan: true` a run stops after planning and shows the
  sub-questions and their search queries for you to edit, remove or add to; **Start research** goes on.
- **Budgets:** time, sources, and cost (`budget.maxCostUsd`, $2 by default; API models only, local and
  subscription models cost nothing). At a limit the run stops gathering, skips the rest and still
  writes the report from what it has. A daily or monthly budget from the Stats page that is used up
  stops a run before it starts or before the report.

- Research uses the engine chosen next to **Web**: with myllama search, myllama searches, reads the
  top pages and the model takes notes from them (works with any model, including local ones); with a
  model's own search (Claude API, OpenAI, Claude subscription), the model searches and reads itself.
- Settings (config.yaml `research:`): `maxSubquestions` (5), `concurrency` (3), `reviewPlan` (false),
  `budget.maxMinutes` (10), `budget.maxSources` (40), `budget.maxCostUsd` (2).
- Notes and the source list of every run are saved to `~/.myllama/data/research/<answer-id>.md`.
- Page fetching only reaches public web pages: no local or private network addresses, no
  non-standard ports, redirects re-checked, size and time limits.
- On a Claude subscription model with native search, a run makes several model calls with searches
  and counts against your plan's usage limits.

## Citations

Answers with sources (web search, native search, deep research) get their `[n]` markers checked:

- **Linked markers:** each `[n]` becomes a small chip. Hover for the source's title, site and snippet;
  click to pin the card. If an answer ends with its own numbered reference list (common when a model
  searches with its own tool), its numbers are read against that list instead of the search results.
- **Deterministic checks**, always on: markers that point at no source are flagged ("Cites [9], but the
  list has 6"), and the panel under the answer says how many sources it cites and how many go unused.
  Deep research drops a step's out-of-range markers instead of letting them point at an unrelated source.
- **Check citations** (button under the answer): reads each cited page and asks a model whether it
  supports each sentence citing it — supported, partly supported, not supported, or couldn't verify —
  with the source's own words as evidence. A "supported" verdict whose quote isn't actually in the page
  is downgraded to "couldn't verify", so the checker can't vouch with invented evidence. Chips are
  colored by the result, which is saved with the answer. It uses the answer's model at low effort and
  counts as `citation_check` usage. Pages that block automated fetching (HTTP 403) can only be checked
  against their title and snippet, which usually ends as "couldn't verify".

## Projects, prompts and context

**Prompts** are plain markdown files, edited in the built-in editor (Source · Split · Preview, toolbar
and shortcuts, Tab between table cells, ⌘F find/replace, outline, word/line/token counts). Edits save
1 s after you stop typing. Edits made elsewhere show up live; if you had unsaved changes too, a banner
shows the diff and lets you keep yours or take theirs. **History** restores any of the last 50 saves.

What a model is sent, in this order (stable parts first, so prompt caching keeps working):

1. `~/.myllama/AGENTS.md` (Settings → Prompt)
2. the project's `AGENTS.md`, then its enabled prompt modules in order
3. the chat's own system prompt (header button, or `/system text`)
4. a summary of compacted history, if any
5. web sources, then the history and your message

**Projects** group chats under shared instructions: **+** next to Projects in the sidebar. A project
opens on its chats, newest first (with a search box once there are more than 8), and a line saying
what new chats start with. **Settings** on that page (also opened for a new project and from a chat's
project menu) sets the name, the model, effort and privacy switches for new chats, edits `AGENTS.md`,
holds the project's documents, and manages **modules**: optional prompt pieces you drag to reorder and
switch on or off. A module's frontmatter can limit it to some
models (`when: ollama:*`). Prompts may use `{{date}}`, `{{project.name}}` and `{{user.name}}`; HTML
comments are notes for you and are not sent. Move a chat into or out of a project from its header.
Deleting a project moves its folder to `~/.myllama/.trash/`; its chats stay.

**Context meter**: the ring in the composer shows how much of the model's window the next send will
use. It turns amber near the auto-compact threshold and red when the send won't fit. Click it for
the breakdown by part (expand history to see the largest turns), the window, the answer's reserve,
**View context** (the exact request) and **Compact now**. The numbers come from:
- Anthropic API models: the provider's own count (`count_tokens`).
- All others: an estimate anchored to the input tokens the provider reported for the previous
  answer, plus the growth since then. In tests this was within 2% from the third turn on (Ollama and
  Claude subscription). A chat's first send is an estimate (typically within 10–15%).
- Ollama: the window is the context Ollama actually loaded the model with (often far below the
  trained window), once the model has run.
- What the provider adds on top of what myllama sends is its own part, not spread over yours: for
  Claude (subscription) and Codex that is their own prompt and tool definitions ("Claude Code's own
  prompt and tools"), a few thousand tokens in a chat and about 9k for Claude in agent mode. The estimate uses the
  first model call of an answer (an agent's or a tool loop's reported input sums all its calls), and
  agent mode is calibrated apart from chat mode.

**Compaction** summarizes older turns into a structured summary (goals, decisions, facts, files, open
questions) and sends that instead; the last 4 turns always go verbatim. It runs automatically before
a send that would pass 80% of the usable window, or on demand: **Compact now** in the meter, or
`/compact [focus]`. Nothing is deleted: the chat shows a "Compacted here" divider that expands to the
summary, editing or retrying an older message works as before, and branches made earlier are
unaffected. The summarizer is the chat's model unless `compaction.model` is set; it counts as
`compaction` usage.

## Canvas and project documents

**Canvas.** When an answer's main output is a deliverable (a report, letter, spec, code file, HTML
page, CSV, SVG or Mermaid diagram), the model writes it as a document. It streams into a panel next
to the chat while the chat itself gets a short note and a card. You can also open any answer or code
block in the canvas, or start an empty document with `/canvas title` or **Canvas ▾ → New document**
in the header.

- **Versions:** every change is a version. Model changes are targeted find/replace edits where
  possible. Your own typing saves automatically as one version per editing session. ‹ › steps
  through versions; **Diff** shows what changed against the previous one; **Restore this version**
  brings an old one back. Versions belong to the branch of the chat they were made on, so switching
  versions of a message shows the matching document.
- **Views:** Preview · Edit · Split · Diff. HTML runs in a sandboxed frame with no network access;
  CSV shows as a table; SVG and Mermaid render.
- **Select text** in a document to **Ask** about it (quotes it into the composer), **Edit with
  instruction** (the model changes only that part), or **Explain**.
- **Open documents are part of the context:** every message of the chat includes their current text,
  plus a note when you edited them since the model last saw them. Close a tab to stop that.
- ⤢ shows the canvas full-window, ⧉ opens it in its own browser window (kept in sync).
- **Export:** Markdown, HTML, Word (needs Pandoc), PDF (via print), or the file with its extension.
- **Save to project** copies the document into the project's `docs/` folder. Later versions keep
  updating that file.

Models that can't call tools still write documents: the canvas uses `<document>` and `<edit>` blocks
in the answer, which the server turns into versions as they stream (DESIGN.md §7.2). Turn this off with
`canvas.auto: off` (Settings → General); answers then stay in the chat.

**Project documents** live in `projects/<id>/docs/`. Add them by dropping text files on the project
page, writing a new one there, or saving from the canvas. Each has a context mode:
- **pinned** (default): sent with every message in the project's chats. The page warns when pinned
  documents take more than 25% of the default model's window.
- **manual:** sent only when a message mentions it, e.g. `@packing-list`.
- **off:** never sent.

Project documents are text files (Markdown, plain text). PDF and Word files can be attached to messages
or searched through the library, but not added as project documents yet.

## Files

Attach files with the paperclip, by dropping them on the composer, or by pasting (screenshots work).
Each file is stored once in `~/.myllama/data/files/` (by content) and read once:

- **PDF:** text and tables as markdown, with page markers. Scanned pages are read with macOS text
  recognition.
- **Word, PowerPoint, Excel, HTML:** converted to markdown, tables included.
- **Text and code:** as they are.
- **Images:** sent as images to models that can see (Claude, vision models in Ollama, OpenAI).
  Other models are told an image was attached.

The chip shows pages, tables and tokens; click it to see exactly the text the model gets. A
document longer than a quarter of the model's window (`extraction.inlineShare`) is cut at a page
boundary, with a note. Models that can call tools can then read the rest by page.

PDF tables, Office files and text recognition come from the **extraction worker**, a small Python
service in `services/py-worker` that the server starts with `uv` (install with `brew install uv`;
its packages install on the first start). Without uv, or with `extraction.worker: off`, a built-in
fallback reads PDF text (no table structure, no scans), Word, HTML and text files.

## Tools

Models that can call tools (most Ollama models, Claude API, OpenAI) can use:

- `web_search`: searches with your search provider and cites the results as [n].
- `web_fetch`: reads a public web page.
- `calculator`: exact arithmetic.
- `read_attachment`: reads pages of an attached file that didn't fit.

The composer's **Tools** menu has a switch each for **Web search**, the **Library** and the
**Calculator**, so there is one place for everything the model can draw on. Each tool's calls can
*run* right away, *ask first* (Allow / Deny in the answer), or be *off*; you set this in the same
menu. Every call shows in the answer, and you can expand it to see what the model got back. An
answer stops calling tools after 8 rounds and then answers from what it has. Claude on the
subscription calls them through an in-process MCP server, Codex through a loopback MCP endpoint for
the answer.

Click an answer's stats line (model · tokens) to see how it was made: model and provider, effort,
temperature, context window, web search, library, the tools offered, agent folder and masking.

## Skills

Skills are instructions for particular kinds of tasks, in the same format as Claude Code and Agent
Skills: a folder with a `SKILL.md` (frontmatter `name` and `description`) and any files it refers
to. myllama has its own skills, apart from Claude Code's, so its chats don't pick up the skills you
use for coding work.

- **Where they come from:** `~/.myllama/skills/` and a project's `skills/` folder (only in that
  project's chats). A name is used once: a project's skill wins over yours.
- **From Claude Code:** **Import from Claude Code…** on the Skills page copies a skill from
  `~/.claude/skills` into `~/.myllama/skills`, unchanged; from then on it is myllama's (edit it
  without touching Claude Code's). Paths in it that point into the Claude Code folder still find the
  copy's files. Using `~/.claude/skills` directly in every chat is still possible (config
  `skills.claude: top` or `all`) but off by default.
- **In a chat:** only a one-line index (name and description) goes with each message. When a request
  matches, a model that calls tools uses `load_skill`, then `read_skill_file` for the files the skill
  refers to (relative paths or the skill's full path both work). Models without tools, including
  Claude on the subscription, reply `LOAD_SKILL: name` or `READ_SKILL_FILE: name path`; myllama
  catches that line, sends what was asked for, and the model carries on. Both show in the answer like
  tool calls. Scripts in a skill aren't run; the model is told so.
- **By hand:** type `/skill name` at the start of a message (the composer suggests names). The skill
  goes in front of that message.
- **The Skills page** (sidebar) lists them with a switch each, their size when loaded, and how often
  and when they were last used. Your skills and project skills open in the editor (Claude's, when
  used directly, are read-only). **New skill** creates one for all chats or for a project.

## Memory and search

**Memory** is what every chat is told about you: `~/.myllama/memory.md`, one thing per line, plus a
project's own `memory.md` for its chats. It goes into the context as its own part (Memory in the
meter), after the instructions. Things get into it three ways:

- **The model saves them:** models that call tools (local ones with tools, the APIs, Claude, Codex and
  Vibe on your plans) get a `remember` tool. Say "remember that I prefer metric units" and the answer
  shows a "Remembered" row; it saves to the project's memory when it's only about the project.
- **`/remember text`** in the composer adds a line yourself (in a project's chat, to the project's
  memory).
- **By hand:** Settings → Memory and the project's settings page open the files in the editor.

Turn it off in Settings → Memory (`memory.enabled` in config.yaml): nothing is sent or added then.
Memory goes to online models too, masked like the rest of a chat that masks names.

**Search across chats** (the magnifier in the sidebar, or ⌘⇧F) finds words in every message and
chat title. Every word must occur; the last one may be the start of a word. Results are chats, best
match first, with up to three matching messages; opening one jumps to it in its chat, switching to its
version if needed. Highlights, notes and chat tags are searched too. The index is SQLite FTS5 in the myllama database, kept current as messages are
written.

## Voice

- **Dictate:** the microphone in the composer records what you say; the server turns it into text with
  whisper.cpp on this computer (`whisper-cli`, after ffmpeg converts the recording), so the audio never
  leaves it. The text lands in the message box for you to check and send. Click again to stop;
  Escape throws the recording away. While an answer runs, dictated text can be queued or steer it
  like typed text.
- **Read aloud:** the speaker under an answer reads it with a voice from the browser (on macOS the
  system voices, which run locally). Code, tables, links and citation markers are left out. The
  automatic voice speaks the answer's language (English, German, French, Spanish, Italian, Dutch,
  Portuguese) and skips macOS's novelty voices; online voices are only used when you pick one. With
  Kokoro set up, the automatic voice uses its neural voices where it speaks the language.
- **Talk** (next to the microphone): a spoken conversation, hands-free. Speech detection in the
  browser hears when you pause; the recording (WAV) is transcribed with whisper.cpp and sent; the
  answer is read aloud a sentence at a time while it's written, then it listens again. Talking over
  an answer that's still being written steers it (reading waits until the model takes it, then goes
  on from there); over one that's only being read, it stops reading and sends what you said. "Stop"
  stops the reading; Escape or End finishes. Spoken turns tell the model it's heard (plain
  sentences, no canvas, short unless asked). With speakers, it needs you louder than its own reading
  and ignores transcripts that match what it just read; headphones work best.
- **Kokoro** (54 neural voices, local): put kokoro-v1.0.onnx and voices-v1.0.bin (from the
  kokoro-onnx releases, about 340 MB) in `~/.cache/kokoro` (or `$MYLLAMA_KOKORO_DIR`); the Python
  worker then starts with its `tts` extra and serves `POST /api/ext/voice/speak`.
- **Silero VAD:** with `ggml-silero-*.bin` next to the Whisper model, whisper-cli runs with `--vad` and
  skips silence and noise.

Settings → Voice shows whether dictation is ready and with which model, sets the spoken language
(`voice.language`, default `auto`) and the model (`voice.model`, default: the largest `ggml-*.bin` in
`~/.myllama/models` or `~/.cache/whisper`), and picks the voice and speed for reading aloud (kept in
the browser). Bigger models make fewer mistakes: base is fast, small is a good balance,
large-v3-turbo the most accurate.

## MCP servers

MCP servers give tool-calling models more tools. Set them up in `~/.myllama/mcp.yaml`, or paste
your `claude_desktop_config.json` (or just its `mcpServers`) in Settings → MCP:

```yaml
mcpServers:
  filesystem:
    command: npx
    args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Documents"]
  notes:
    url: http://127.0.0.1:8808/mcp      # streamable HTTP
    headers: { Authorization: "Bearer ${keychain:notes}" }
    policy: auto                         # myllama: the default approval for its tools (ask)
    enabled: false
```

- `command`/`args`/`env`/`cwd` start a stdio server; `url`/`headers` connect over streamable HTTP.
  Values in `env` and `headers` can be `${keychain:name}` or `${env:NAME}` references.
- Servers start with myllama and restart when their entry changes. Settings → MCP shows each one's
  status, tools, version and recent log, with a switch and **Restart**; the switch writes
  `enabled:` back to the file and keeps your comments.
- Turn a server on for a chat in the composer's **Tools** menu. Its tools are named
  `mcp__server__tool` and **ask first** by default; change that per server or per tool in Settings →
  MCP. Text results go to the model; images and audio are only described.

## Pseudonymized names and identifiers

Names you list, and identifiers such as email addresses and phone numbers, are replaced by
placeholders before a chat's text goes to an online model, and turned back in the answer. The
**Mask** menu in the chat header has a switch for each, **Names** and **Identifiers**, per chat; the
project's settings page sets them for its new chats. Both are off by default.

- **The list** is `~/.myllama/pseudonyms.yaml`, edited in Settings → Privacy or by hand. Each name has
  other forms it is written in ("Anna", "Frau Schmidt") and a kind (person, organization, place,
  other). It is sent as a placeholder such as `[PERSON_1]` or `[ORG_1]`, the same one every time.
  **Import a list** takes one name per line (`Anna Schmidt; Anna, Frau Schmidt`), pasted or from a
  text or CSV file.
- **Identifiers by pattern:** email addresses, phone numbers, IBANs and card numbers (both checked by
  their checksums) are masked too, as `[EMAIL_1]`, `[PHONE_1]`, `[IBAN_1]`, `[CARD_1]`; IP addresses can
  be turned on, and you can add your own patterns (a label and a regular expression, e.g. a customer
  number `KD-\d{6}` → `[CUSTOMER_NUMBER_1]`). The same value always gets the same placeholder (kept in
  the local database), however it is written ("+49 761 1234567" and "0049 (0) 761-123 45 67" are one).
  Settings → Privacy has a box to try a text and see what would be sent. The model is told the
  placeholders are deliberate, so it uses them as written.
- **Names not on the list are found and masked too.** Before text goes to an online model, the new
  parts of it (your message, attachments, tool results…) are searched for people and organizations
  on this computer: with GLiNER in the Python worker if you install it (Settings → Privacy → Find names
  with → GLiNER, about 1 GB with its model; about 50 ms per message), else with a local model through
  Ollama (the smallest one
  of 7–15 billion parameters, e.g. llama3.1:8b; set another with `privacy.detectModel`). Each name found
  gets a placeholder of its own (`[PERSON_4]`) that it keeps in every chat. The chat shows what was
  found above the composer: **Add to list** moves it to your list with the same placeholder, **Don't
  mask** sends it as written from then on. Settings → Privacy lists every name found, with a switch
  each. `privacy.detectNames` in config.yaml: `auto` (default), `worker`, `model` or `off`;
  `privacy.detectPlaces` adds places. Detection can miss a name: the list is the guarantee.
- **Suggesting names for the list:** a local model reads a chat (**Find names in this chat…** in the
  switch's menu), a pasted text or a document (PDF, Word…) in Settings → Privacy, and suggests the
  names it finds. You tick the ones to add. This text never goes to an online model.
- **What is replaced:** everything myllama sends to Anthropic, OpenAI, Mistral, Claude (subscription), Codex and Vibe
  for that chat: messages and history, system prompts, attachments, open documents, library passages,
  tool results, compaction summaries, deep research and claim checks. **View context** shows the
  request with the placeholders. Local models get the real text.
- **Answers:** placeholders in the answer, its thinking and its tool calls are shown as the real
  names. A name comes back in its main form: "Dear [PERSON_1]" reads "Dear Anna Schmidt", even if you
  wrote "Frau Schmidt".
- **Tools:** tools on this machine (library search, attachments, skills, calculator) get the real names;
  web searches and MCP servers get the placeholders, and web search queries leave them out.
- **Not covered:** images, and in agent mode the files Claude, Codex or Vibe read themselves. With
  detection off, names that are not in the list are sent as they are.
- **Forms of a name:** a listed name is also masked with a genitive s ("Annas Bericht" →
  `[PERSON_1]s Bericht`); other inflected forms need to be listed as aliases.

## Library

The **Library** page (sidebar) indexes folders of documents so models can search them and cite
**file and page**. Add a folder, for example `~/Documents/Papers`. Every PDF, Office file, note and
text file in it is read where it is, nothing is copied, using the same extraction as attachments.

- **Index:** files are split into passages by page and heading (about 800 tokens, tables kept whole)
  and indexed twice: by keywords (SQLite FTS5) and by meaning (vectors from a local Ollama embedding
  model such as `qwen3-embedding:0.6b`, stored with sqlite-vec). The index lives in your myllama
  database.
- **Changes:** files added, changed or deleted in these folders are picked up automatically.
  Changing the embedding model rebuilds the index.
- **Search:** both rankings are fused (reciprocal rank fusion). *Try a search* on the page shows what
  a model would get, with each passage's keyword and meaning rank.
- **In a chat:** turn on **Library** in the Tools menu; it is remembered for that chat. A project's
  settings choose whether its new chats start with it on (outside projects it starts off). Models
  that call tools search the library
  themselves (`library_search`). Others, including Claude on the subscription, get the best passages
  with your message. Either way, citations like [2] say "report.pdf, p. 3", and clicking one opens
  the file's text at that page. **Show in Finder** opens the file itself.
- **Without an embedding model:** search is by keywords only. Pull one in Settings → Local models.

## Other apps (OpenAI-compatible API)

Editors and scripts on this computer can use myllama's models through an OpenAI-compatible API at
`http://localhost:7331/v1`. Add the app in **Settings → Other apps** (a name, optionally a project) and
copy its key, shown once; in the app, set the OpenAI base URL to that address and the API key to the
key. Model ids are myllama's (`GET /v1/models`: `ollama:llama3.2:3b`, `claude-code:sonnet`…). Requests
get the project's prompt and masking and the budgets; what each app used shows there and in Stats.

## Local models (Ollama)

**Settings → Local models** does what you'd otherwise do with the `ollama` CLI:

- **Running:** models loaded in memory, with size, the context they were loaded with and when they
  unload. **Unload** frees the memory right away.
- **Pull** a model by name (`qwen3:8b`, as on ollama.com/library) with a progress bar. Downloads run
  on the server and keep going if you leave the page. Pulling an installed model updates it.
- **From Hugging Face:** paste a repository with GGUF files (`ggml-org/gemma-3-4b-it-GGUF`, or its
  address) to see its quantizations with their sizes and whether it can see images, and pull one
  (`hf.co/<repo>:<quant>`; Ollama brings the vision projector along).
- **Installed:** size, parameters and quantization, capabilities. Each model has these actions:
  - **Load:** loads it into memory now, so the first answer starts faster.
  - **Duplicate** and **Rename:** both share the downloaded weights, so they take almost no extra space.
  - **Variant…:** makes a new model from a Modelfile prefilled with the model's parameters (e.g.
    `PARAMETER num_ctx 32768` for a larger context, `SYSTEM """…"""` for a built-in prompt).
  - **Delete**.

A model built with `num_ctx` reports that as its context window, so the context meter is right even
before the model is loaded.

## Usage and cost

Every model call is recorded locally: chat answers, plus the calls you don't see (research steps,
compaction, citation checks). Each record has the tokens the provider reported, its cost, its speed,
and how full the context was.

- **Message footer:** tokens in and out, reasoning, cached, speed, time to first token, and cost.
  Hover for the breakdown, including every other call behind that answer (e.g. citation checks).
- **Chat Stats** (context ring → Stats):
  - totals for the path you see, for the whole chat (retries and edits cost too) and for chats
    branched from it;
  - cache hit rate and calls by kind;
  - a chart of the context per answer by part (history, instructions, documents, sources,
    summary), with compactions and model switches marked.
- **Stats page** (sidebar):
  - tokens or cost per day, stacked by provider or model;
  - tables by provider (with cache hit rate) and by model, top chats and projects;
  - local model speed and time to first token by context size;
  - background work and subscription use.
  - Filter by date range, provider, model, project and kind; export CSV or JSON.
- **Costs** use list prices per million tokens at the time of the call, stored with each record, so
  later price changes don't rewrite history. Claude API prices are built in. Other models can be
  priced in Settings → Models (`pricing.inputPerMTok`, `outputPerMTok`, optionally
  `cacheReadPerMTok`, `cacheWritePerMTok`). Calls to an API model without a price are counted and
  marked. Subscription and local models have no per-token cost.
- **Budgets** (Stats page): daily or monthly limits for all API use, one provider or one project. The
  composer warns when the next send (estimated from the context meter plus a typical answer) would
  go over one.

## Thinking effort

The composer shows a **Think** switch for models whose thinking is on/off (most Ollama models) and an
**effort** menu (Low … Max) for models with levels (Claude, OpenAI reasoning models). Levels a model
doesn't support are greyed out and requests are snapped to the nearest supported level. Current
Claude models always think; their lowest setting is Low, not Off. Per-model levels can be changed in
Settings → Models.

The server listens on `127.0.0.1` only and rejects requests whose `Host` or `Origin` isn't loopback.

## Layout

```
apps/backend        Hono server: features/, routes/, chat/ (endpoints, the streamed reply, the round loop,
                    tool runner), context assembly, settings, projects, skills, MCP, the wiring and the
                    extension loader (kernel/)
apps/frontend       React UI in feature folders: components/chat, canvas, settings, pages, ui; hooks/
                    holds the chat view's state; extensions.ts loads the extensions' browser parts
extensions/         features as packages (server/ and web/ each): apis, memory, notes, research, stars,
                    voice (ARCH.md §2.1)
packages/core       shared types by domain (chat and the conversation tree, usage, settings, projects, …)
packages/providers  provider adapters: Ollama, Claude/Codex/Vibe subscriptions, Anthropic, OpenAI, Mistral
packages/search     web search providers (SearXNG, Brave, Tavily, DuckDuckGo, Wikipedia)
packages/markdown   streaming-safe markdown renderer (Shiki, KaTeX, Mermaid)
packages/editor     markdown editor (CodeMirror 6) used for every prompt file
packages/common     small server-side helpers (paths, YAML files, atomic writes, JSON in replies, globs)
packages/kernel     the hook bus, supervised local services and the event bus
packages/store      the SQLite database (migrations, row helpers)
packages/stats      usage events, prices, statistics and budgets
packages/documents  canvas documents and the <document>/<edit> stream parser
packages/tools      built-in tools and the document tools (outline, read_section, read_pages)
packages/retrieval  the library index, uploads and extraction, chunking, the scratch store
packages/privacy    masking, name detection, pseudonyms
packages/research   the research engine, citation checks, page fetching
packages/agents     workspace tools, guardrails, rules, workflows, tools from OpenAPI specs
packages/extension-api  what an extension may use: manifest, server context, UI slots
packages/ui         browser pieces the app and extensions share (icons, settings kit, requests, events)
services/py-worker  optional Python service (extraction, OCR, GLiNER, Kokoro), started with uv
config.example      sample ~/.myllama files
```


## How versions and branches behave

- **Edit** adds a new version of your message and answers it with the model selected in the composer.
- **Retry** adds a new version of the answer; the ⌄ next to it retries with another model. Neither
  changes the composer's model.
- Switching to another version shows that version's most recent continuation.
- **While an answer runs**, Enter **queues** what you type (it goes out when the answer finishes;
  after a stop the queue waits) and ⌘↵ **steers** the running answer: the model gets the message at
  its next step (after a tool call, between tool rounds, or when it would stop; Claude through its
  hooks, Codex and Vibe after their current run) and continues the same answer, where it shows as
  "You added …". Deep research takes it into the remaining steps and the report.
- **Compare** (in the composer) adds one or two more models: each message is then answered by the
  composer's model and those, at the same time, side by side. **Continue with this** picks the answer
  the chat goes on from (the composer's model's by default). They are versions of one answer, so
  the ‹ › arrows work too, and any message with several versions can be shown side by side with the
  columns button under it. Not with deep research or agent mode.
- **Star** (☆ under an answer) bookmarks it. **Starred** in the sidebar lists your starred answers
  with their question and chat; opening one jumps to it, switching to its version if needed.
- **Highlight** text in a message by selecting it: pick a colour, add a note and tags. Chats get
  tags and a colour (the tag button in the header), and **Export with notes** downloads a chat as
  Markdown with its highlights. **Notes** in the sidebar lists highlights by tag and exports them;
  search finds notes and tags.
- **Branch** opens a new chat whose history is the conversation up to that answer. The history is
  shared with the original, not copied. Deleting the original hides it; it is removed for good once
  no branch uses it any more.

## Reading by handle, kept rules and sub-chats

How documents reach the model is a setting per project (project settings → Context) and per chat
(Tools menu → Documents):

- **whole** (the default): pinned project documents and attachments go into the prompt, as before.
- **in parts, by handle**: the model gets their names and sizes ("Documents you can read from") and
  reads only what it needs with `list_documents`, `outline` (a document's headings, sizes and pages),
  `read_section` (by heading, its number, or §n of the outline) and `read_pages`. Library files (when
  the chat uses the library), the project's documents and attachments are all documents
  (`lib:<id>`, `doc:<file>`, `att:<sha>`).
- **hybrid**: documents under 2,000 tokens go in whole, larger ones by handle.

What an answer reads (sections, pages, library passages) counts against a **reading budget** per
answer (project settings, default 20,000 tokens); past it, the model is told to answer with what it
has. A chip under the answer ("Pulled 4 times · ≈19,029 tokens") opens the **trace**: the question,
each search, outline and read with its size, and the answer.

In these modes a chat also has a **scratch store**: pages `web_fetch` opens are kept there (the model
gets the start and a handle, `scratch:<id>`), and `save_note` keeps intermediate results. Both stay
out of the context until read; `search_scratch` finds them by keyword. And models that run
myllama's tool loop get **`delegate`**: it hands a step ("read these 20 contracts and report the
change-of-control clauses") to a helper with its own empty context, the same model and masking, the
tools that run without asking, and its own reading budget; only the result comes back. (Claude Code,
Codex and Vibe have their own sub-agents.)

**Kept through compaction:** a line that starts with `rule:` in your message, and any message you
mark **Keep** (the pin under it), is carried on word for word in every later summary, however old.
A project can also say what its summaries must keep (`summary.keep`, e.g. "amounts, deadlines,
parties"), how long they may be (`summary.maxWords`) and which model writes them (`summary.model`).

## Rules

Rules are enforced by myllama around every chat turn, whatever the model says. They live in
`~/.myllama/rules.yaml` (Settings → Rules), a project's `rules.yaml` (its chats only) and a skill's
`rules.yaml` (while the skill is loaded in the chat). Each rule fires on one event, can be limited to
a tool (`tool: mcp__github__*`), a project, a skill or text matching a regex (`match:`), and does one
thing:

| Event | Actions |
|---|---|
| `before_send`: the request about to go to the model (your messages and tool results; real values, before masking) | `block` (not sent; you see why), `rewrite`, `note` (an instruction added to the request), `command` |
| `before_tool`: a tool call the model made | `block` (the model is told why, however often it tries), `ask` (you approve it, even if the tool normally runs by itself), `rewrite` (its arguments), `command` |
| `after_tool`: what the tool returned | `block` (withheld from the model), `rewrite` (e.g. redact), `command` |
| `after_answer`: the finished answer | `note` (shown under it), `command` |

A `command` rule runs your script with `sh` in `~/.myllama`; it gets the event as JSON on stdin.
Exit 2 says no (stderr is the reason); or print JSON: `{"decision": "allow" | "deny" | "ask",
"message", "arguments", "text"}`. Every firing shows in the answer as a "Rule" row, and Settings →
Rules lists the rules, any problems in the files and the last firings. `config.example/rules.yaml`
has examples.

## API tools

An API with an OpenAPI 3 description becomes tools: Settings → APIs, give it a name, the spec's URL
(or a file in `~/.myllama`), a base URL if the spec names none, and how its key is sent (Bearer
token, a header or a URL parameter). The key goes to the Keychain; `apis.yaml` only holds a
reference. Tick the operations models may call, then switch the API on for a chat in the composer's
Tools menu. Calls that only read (GET) run by themselves, the others ask first; change it per
operation. Results come back as the HTTP status and the body (JSON pretty-printed, cut at 20,000
characters). With masking on they get placeholders, like MCP tools. Agent mode (Claude, Codex, Vibe)
gets them too, as myllama's tools. Specs from a URL are cached, so the tools keep working offline.

## Services and features

Settings → **Services** lists the programs myllama works with: the Python worker and MCP servers
(started by myllama, with a Restart button), whisper.cpp, Ollama, Claude Code, Codex and Vibe, each
with its state. Below it, **Features** lists what myllama is made of (chats, library, privacy…) and
its extensions (memory, voice, highlights and notes, starred answers, deep research, API tools), with
the tools, hooks and services each adds. Optional ones can be turned off there or in config.yaml
(`features.disabled`): their tools, hooks and endpoints stop at once, and their part of the page goes
on the next reload. Turning one on that didn't start with myllama needs a restart.

## Roadmap

Built: M1–M14, M18, M19 (v1), M20–M26 (M25 without images), M34 and M35. Planned in [ROAD.md](docs/ROAD.md) §5, in four phases,
each milestone released as its own version:

1. **v0.6:** the extensions (M34), the subscription providers as extensions (M35), clarifying
   questions for deep research (M14), a notebook canvas (M19, v1), GGUF models from Hugging Face
   with speech as audio files (M25) and an OpenAI-compatible endpoint for other apps (M26), all built.
2. **v0.7, research and knowledge:** agent memory (M37 built, M38–M41), entities and relations with a graph view (M15), ontologies and
   Obsidian (M16), a research workspace of questions (M17), and a due-diligence template for a deal
   room as their test case (M27).
3. **v0.8:** privacy coverage for images, addresses and agent reads (M30), retrieval quality (M31),
   MCP and skills complete (M32), everyday polish (M33), and image generation (M36) once Ollama
   serves image models.
4. **v0.9:** a security review (M28) and a check against the live provider APIs (M29).

## Known limits

- Anthropic and OpenAI adapters are covered by tests against recorded API stream formats; the
  OpenAI adapter was also run live against Ollama's OpenAI-compatible endpoint. Neither has been run
  against the real Anthropic or OpenAI APIs yet (no API keys were used while building).
- Earlier thinking isn't replayed to Claude: history is sent as text, which keeps model switching
  simple but drops the model's previous reasoning.
- The OpenAI models endpoint reports no context window; set `contextWindow` in Settings → Models if
  you need it.
- Only one answer streams at a time (messages written meanwhile are queued or steer it).
- Chat titles are the first line of the first message (model-generated titles come later).
- Ollama's context length is whatever Ollama loads the model with unless `numCtx` is set in
  `models.yaml`. The meter learns it from Ollama once the model has been loaded.
- Editor: AI commands on a selection (⌘K), pasting images, and the YAML mode for config files are
  not built yet (the config files keep their plain text editor in Settings → Files).
- Files: long attachments are cut and read by page through `read_attachment`; they aren't indexed
  like library files. Sound files can be attached but models can't listen to them (dictation
  transcribes the microphone only).
- Images: generating and editing images isn't built (ROAD.md M36): the Ollama here refuses image
  models over its API. Text-to-audio makes speech only (Kokoro), no sounds or music.
- Voice: conversation mode was tested with recorded speech, not a live microphone and speakers in one
  room; with speakers, speak up or use headphones. Kokoro has no German or Dutch voices.
- Skills: per-project switches aren't built (a switch applies everywhere), skill scripts never run,
  and `@skill` in the composer isn't built (use `/skill name`).
- MCP: tools only. MCP resources, prompts, sampling and OAuth sign-in aren't built (HTTP servers that
  need OAuth can use a token header instead).
- Pseudonymization replaces listed names (with their aliases and a genitive s) and names found by
  detection, which can miss some (in tests both engines missed a one-word company name). Pattern masking doesn't catch street addresses or birth
  dates. Neither covers images or the files an agent reads itself. **View context** shows names found
  in earlier sends; a new name in the draft is found when it's sent.
- Codex: answers arrive per message rather than token by token (`codex exec` reports whole messages),
  and agent mode can't ask before a command (the sandbox is the limit). Codex reads your
  `~/.codex/config.toml`, including its MCP servers.
- Mistral: not yet tried against the live API or a signed-in Vibe (built from the SDK's types and Vibe's
  docs, tested with fakes). Vibe answers arrive whole, without thinking or per-call rows, and its
  agent mode can't ask before a call.
- Deep research: it runs on the chat's model (no separate cheaper worker model yet), the optional
  review pass (checking every claim) isn't automatic (use **Check citations** on the answer), and
  clarifying questions are asked only before a run starts, not when one is resumed.
- Agent mode: no file browser or diff of the whole folder; edits show per tool call. Claude Code's
  subagents and to-do list show as single rows.
- Library: no reranker yet (fused keyword + vector ranks only), no per-folder scopes in the composer,
  and project documents' "indexed" mode still isn't built.
- Local models: there's no search of the Ollama library (it has no public API; the tab links to
  ollama.com/library), and pushing models to a registry isn't built.
- Stats: OpenAI prices aren't built in (set them per model). Costs haven't been compared against the
  Anthropic and OpenAI dashboards yet, since no API key was used while building M6. Claude Code
  usage limits aren't shown (the SDK doesn't report them). Answers from before M6 have no context
  composition, so their growth chart shows a single "history" area.
- Notebooks: Python runs in the browser with Pyodide, which is loaded from cdn.jsdelivr.net the first
  time (no offline copy yet). The model doesn't see the outputs of the cells, and only the chat's
  attached files are handed in (no library files or URLs). Python on this computer (`run_python`) and
  background scripts aren't built.
- Canvas: the model can't yet ask before creating a document (`canvas.auto` is `auto` or `off`), and
  an edit it can't apply is reported in the chat rather than retried automatically. The pop-out window shows new versions as they are saved,
  not the live stream.
- The context drawer can't yet exclude a part for one turn, and switching models only re-measures
  the context; it doesn't preview a different tokenizer.
- Inline `$…$` math is on; amounts like "$5 per month" are recognised as prices, but unusual
  formats can still be read as math.

## License

Apache-2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)). The optional extensions in `extensions/optional/` are
Apache-2.0 too, but the subscription providers drive the providers' own agents under those providers'
terms, and `pymupdf` installs PyMuPDF (AGPL-3.0) into the worker; both at your own risk. The Python
worker's own PDF engine is pdfplumber (MIT). `just licenses` lists the dependencies' licenses; [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) has them all.
