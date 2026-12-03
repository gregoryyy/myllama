# myllama reference

The settings, files and details behind the features. What each feature does and how to use it is in
the [User Guide](user-guide.md); how it works is in [DESIGN.md](DESIGN.md), and how it's built in
[ARCH.md](ARCH.md). `config.example/` has an annotated example of each settings file.

## 1. Files and environment

Everything lives in `~/.myllama/` (`MYLLAMA_HOME` moves it):

| Path | What it holds |
|---|---|
| `data/myllama.db` | chats (as a message tree), usage events, editor history, canvas documents, the library index, research jobs; made on first start |
| `data/files/` | attached files, stored once per content, and their extracted text |
| `data/research/` | the notes and sources of deep research runs |
| `data/launch-token` | the token browsers sign in with (mode 600; SEC.md) |
| `AGENTS.md` | the global system prompt (Settings → Prompt) |
| `memory.md` | what every chat is told about you |
| `projects/<id>/` | `project.yaml`, `AGENTS.md`, `prompts/*.md`, `docs/`, `skills/`, `memory.md`, `rules.yaml`, `workflows/` |
| `calendar.yaml` | calendars from `.ics` files or URLs, and the projects that see them (§13) |
| `skills/<name>/SKILL.md` | your skills |
| `config.yaml` | general settings (§2) |
| `providers.yaml`, `models.yaml` | providers and per-model settings (§3) |
| `mcp.yaml` | MCP servers (§9) |
| `pseudonyms.yaml` | names to mask (§10) |
| `rules.yaml` | rules (§11) |
| `apis.yaml` | APIs whose operations become tools (§12) |
| `workflows/*.yaml` | workflows (§6) |
| `secrets.env` | API keys when there is no usable keychain (mode 600) |

Every file is optional and can be edited in **Settings** or by hand; either side updates live.
Settings keeps your comments and any sections it doesn't know. A file with an error isn't applied:
the last valid version stays in use and Settings shows the error.

**API keys** are stored in the macOS Keychain (service `myllama`); settings files hold only a
reference, `${keychain:name}` or `${env:NAME}`, and keys never reach the browser.
`ANTHROPIC_API_KEY` and `OPENAI_API_KEY` work as a fallback. Without a usable keychain, or with
`MYLLAMA_SECRETS=file`, keys go to `secrets.env`.

**Environment variables:**

| Variable | Effect |
|---|---|
| `MYLLAMA_HOME` | the data folder (default `~/.myllama`) |
| `MYLLAMA_PORT` | the server's port (default 7331, also `server.port`) |
| `MYLLAMA_WEB_PORT` | the dev UI's port (default 5173) |
| `MYLLAMA_SECRETS=file` | keys in `secrets.env` instead of the Keychain |
| `MYLLAMA_OPEN_BROWSER=off` | don't open the browser on start |
| `MYLLAMA_LAUNCH_TOKEN=off` | browsers needn't sign in |
| `MYLLAMA_KOKORO_DIR` | where the Kokoro voice files are (default `~/.cache/kokoro`) |
| `OLLAMA_HOST` | Ollama's address (default `http://127.0.0.1:11434`) |

## 2. config.yaml

| Key | Default | Effect |
|---|---|---|
| `server.port` | 7331 | the server's port, after a restart |
| `server.openBrowser` | true | open myllama, signed in, when the server starts |
| `security.launchToken` | true | `/api` answers only signed-in browsers; the links the server opens and prints carry a one-time code (two minutes, ten for the printed one), not the token |
| `defaults.model`, `defaults.effort`, `defaults.maxOutputTokens` | | what new chats start with |
| `defaults.maxReplyChars` | 250000 | characters of text and thinking one answer may stream before it's cut off; a reply that keeps repeating itself is cut off sooner |
| `user.name` | | `{{user.name}}` in prompts |
| `compaction.model` | the chat's model | the model that writes summaries |
| `canvas.auto` | `auto` | `ask` offers a new document in the answer with Open in canvas; `off` keeps deliverables in the chat |
| `helper.model` | the smallest local chat model of 7–15B | the local model that writes chat titles and proposes the next prompt; never an online one |
| `helper.titles`, `helper.nextPrompt` | true | a title after a chat's first answer; a proposed next prompt after each answer |
| `extraction.inlineShare` | 0.25 | the share of the window one attachment may take before it's cut at a page |
| `extraction.worker` | `auto` | `off` uses the built-in fallback (§7) |
| `tools` | | the approval per tool: run, ask or off; `web_fetch: auto` also reads addresses the chat didn't name without asking |
| `library.*`, `skills.*` | | library and skills settings; `skills.claude: top` or `all` also uses `~/.claude/skills` |
| `memory.enabled` | true | memory on or off |
| `research.*` | | deep research (§6) |
| `budgets` | | daily or monthly limits (the Stats page sets them) |
| `guardrails.*` | | agent limits (§6) |
| `privacy.*` | | name detection (§10) |
| `voice.model`, `voice.language` | the largest model, `auto` | dictation (§8) |
| `features.disabled` | `[]` | optional features and extensions left out |

## 3. Providers and models

**providers.yaml**, per provider: `type` (ollama, anthropic, openai, mistral, claude-code, codex,
vibe), `enabled`, `baseUrl`, `apiKey` (a reference), `api` (`responses` or `chat`),
`refusalFallbacks`, `promptCaching`, and for the subscription providers `binary` (another `claude`,
`codex` or `vibe`) and, for Vibe, `models` and `contextWindow`. The built-in providers need no entry;
an entry overrides one or adds an OpenAI-compatible server (LM Studio, vLLM, llama.cpp…).

**models.yaml**, `overrides.<provider:model>`: `numCtx`, `keepAlive`, `contextWindow`,
`maxOutputTokens`, `temperature`, `effortLevels` and `pricing` (`inputPerMTok`, `outputPerMTok`,
optionally `cacheReadPerMTok`, `cacheWritePerMTok`). Claude API prices are built in; OpenAI and
Mistral prices aren't, and calls to an API model without a price are counted and marked. The OpenAI
models endpoint reports no context window: set `contextWindow`. Ollama loads a model with its own
default context unless `numCtx` is set; a model built with `PARAMETER num_ctx` reports that as its
window before it's loaded. Effort requests snap to the nearest level a model supports; current Claude
models always think, so their lowest level is Low.

**Subscription providers** are extensions, off until added (`just extension add claude-code`, `codex`
or `vibe`, then restart; `just extension remove <name>` takes one out). Settings → Providers shows the
provider's terms and asks you to accept them before it runs; each provider's terms decide whether
using a plan this way is allowed (`extensions/optional/README.md`). Their API-key variables are
removed, so they never bill an API, and usage is recorded as "subscription".

| | Claude | Codex | Mistral Vibe |
|---|---|---|---|
| Install and sign in | Claude Code, `claude` once | `npm install -g @openai/codex`, `codex login` | `uv tool install --python 3.14 mistral-vibe`, `vibe` once |
| Runs | the installed `claude`, else the SDK's own copy | your `codex` | your `vibe` (headless, 3.1.5) |
| In a chat | Claude Code's tools, MCP, skills and CLAUDE.md off; myllama's prompt and tools through an in-process MCP server | read-only sandbox in `~/.myllama/codex`; myllama's prompt as developer instructions; tools on a loopback MCP address per answer | Vibe's tools off; myllama's tools through its agent socket (a Unix socket per answer); the answer arrives whole |
| History | a Claude Code session forked per answer (in `~/.claude/projects/`, under a folder for `~/.myllama/claude-code`) | a thread per path; retry, edit and branch start a new one with a transcript | Vibe's session; retry, edit and branch start a new one with a transcript |
| Models | Claude Code's | `codex debug models` | `default` (Vibe's choice) and aliases in `vibe: { models: [...] }`; `mistral-medium-3.5` listed |

From another model's answer, each gets the history as a transcript. With native web search, Claude
uses Claude Code's WebSearch and WebFetch, the only Claude Code tools myllama enables in a chat.

**Mistral API:** models are listed once, under their `-latest` name; Effort sets `reasoning_effort`;
`https://api.eu.mistral.ai` as the base URL for the EU endpoint.

## 4. Web search

Settings → Search picks the provider: SearXNG (self-hosted; `just searxng-up` runs one in Docker on
`http://127.0.0.1:8888`, from `services/searxng/`), Brave or Tavily (API key), DuckDuckGo or
Wikipedia. Auto mode tries them in that order and falls back on failure. DuckDuckGo often blocks
scripted requests and Wikipedia isn't general search, so SearXNG or a Brave or Tavily key gives good
results. A model's own search is billed by its provider per search.

## 5. Context

- A prompt module's frontmatter can limit it to some models: `when: ollama:*`.
- The context meter turns amber near the auto-compact threshold and red when the send won't fit. A
  chat's first send is an estimate (typically within 10–15%); Claude in agent mode adds about 9k
  tokens of its own; agent mode is calibrated apart from chat mode.
- Compaction keeps the last 4 turns verbatim and summarizes the rest as goals, decisions, facts, files
  and open questions; it counts as `compaction` usage. A project can set what summaries keep
  (`summary.keep`, e.g. "amounts, deadlines, parties"), their length (`summary.maxWords`) and their
  model (`summary.model`).
- Documents reach the model **whole** (default), **in parts, by handle** or **hybrid** (whole under
  2,000 tokens): project settings → Context, or the Tools menu → Documents per chat. Handles are
  `lib:<id>`, `doc:<file>`, `att:<sha>` and `scratch:<id>`; the reading tools are `list_documents`,
  `outline`, `read_section`, `read_pages` and `search_scratch`. The reading budget is 20,000 tokens per
  answer by default (project settings).
- A manual project document is sent when a message mentions it: `@packing-list`.

## 6. Agents, research and workflows

**Agent tools:** Claude gets Claude Code's Read, Edit, Write, Bash, Glob and Grep (plus web search and
fetch with web search on); its other tools are left out because their definitions cost about 26k
tokens a call. Other tool-calling models get `list_files`, `read_file` and `search_files` (run by
themselves) and `write_file`, `edit_file` and `run_command` (ask first), up to 40 rounds an answer.
Commands typed in the workspace pane run up to 120 s each. `delegate_each` runs three at a time.
`/goal text --minutes 10 --tokens 50000 --usd 1` sets a goal's budget.

**Guardrails** (`guardrails` in config.yaml, Settings → General):

| Key | Effect |
|---|---|
| `folders` | folders besides the working folder an agent may use |
| `commands.deny` | commands that never run (built in: `sudo`, `rm -rf /`, piping into `sh`…) |
| `commands.allow` | when set, the only commands allowed |
| `hosts.allow`, `hosts.deny` | hosts for fetching and APIs |
| `budget` | tokens, minutes and dollars per answer |

Paths and commands that reach outside the folder (absolute paths, `~`, `cd ..`) are blocked for
myllama's tools and Claude's (through Claude Code's PreToolUse hook). Codex and Vibe have no per-call
hook; Codex's sandbox is its limit.

**Workflows** are YAML files in `~/.myllama/workflows/` or a project's `workflows/`: inputs, and steps
that call a tool or give a prompt to a helper (temperature 0, the reading tools unless the step says
otherwise), once or for each item of an earlier step's output (`each:`). `/workflow summarize-folder
folder=contracts` runs one; `config.example/workflows/summarize-folder.yaml` is an example.

**Deep research** (`research:` in config.yaml):

| Key | Default |
|---|---|
| `maxSubquestions` | 5 |
| `concurrency` | 3 |
| `reviewPlan` | false |
| `clarify` | on (`off` skips the questions) |
| `budget.maxMinutes` | 10 |
| `budget.maxSources` | 40 |
| `budget.maxCostUsd` | 2 (API models only) |

It searches with the engine chosen next to **Web**: with myllama's search, myllama reads the top pages
and the model takes notes; with a model's own search, the model searches itself (on a Claude plan,
against its usage limits). Page fetching reaches public addresses only, on standard ports.

## 7. Files and the extraction worker

The worker (`services/py-worker`) reads PDF tables, Office files and scans. The server starts it with
`uv` (`brew install uv`); its packages install on first start, and `just worker ocr ner tts` adds
GLiNER (about 1 GB) and Kokoro. It reads PDFs with pdfplumber; `just extension add pymupdf` switches
to PyMuPDF (faster, AGPL-3.0). Without uv, or with `extraction.worker: off`, a fallback reads PDF text
(no tables or scans), Word, HTML and text files.

The built-in tools are `web_search`, `web_fetch`, `calculator` and `read_attachment`; an answer stops
calling tools after 8 rounds. `web_fetch` reads public `http(s)` addresses on ports 80 and 443 only,
checks the address it connects to (a name that resolves to this Mac or the local network is refused,
also on a redirect), and asks first for an address that no message, search result or page in the chat
contained (M28).

Requests to the server (M28): the `Host` must be a loopback name; an `Origin` must be one of
myllama's own ports (any loopback port for `/v1`); `/api` refuses requests the browser marks
`Sec-Fetch-Site: cross-site` or `same-site`, except `/api/mcp/oauth/callback`. Bodies are limited to
250 MB for files (multipart) and 25 MB otherwise.

## 8. Voice

Dictation needs whisper.cpp and ffmpeg (`brew install whisper-cpp ffmpeg`) and a `ggml-*.bin` model
in `~/.myllama/models` or `~/.cache/whisper`: base is fast, small a good balance, large-v3-turbo the
most accurate. A `ggml-silero-*.bin` next to it makes whisper-cli skip silence (`--vad`). Kokoro's
voices need `kokoro-v1.0.onnx` (about 310 MB) and `voices-v1.0.bin` (about 27 MB) from the
kokoro-onnx releases in `~/.cache/kokoro`, and the worker's `tts` extra. The reading voice and speed
are kept in the browser.

## 9. MCP servers

`~/.myllama/mcp.yaml` has the shape of Claude Desktop's `mcpServers` (Settings → MCP takes a pasted
`claude_desktop_config.json`):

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

`command`, `args`, `env` and `cwd` start a stdio server; `url` and `headers` connect over streamable
HTTP. `sandbox: true` runs a stdio server under `sandbox-exec` (M28): no reading of `~/.ssh`, `~/.aws`,
the Keychains, browser data and `~/.myllama/data`; writes only in `cwd`, the temporary folders,
`~/.npm`, `~/.cache`, `~/Library/Caches` and `sandbox.write`; no network unless
`sandbox: {network: true, write: [...]}`; `open`, `osascript` and `launchctl` can't be started. `env` and `headers` take `${keychain:name}` and `${env:NAME}`. A server restarts when its entry
changes; the switch in Settings writes `enabled:` back and keeps comments. Tools are named
`mcp__server__tool`; images and audio in results are only described.

## 10. Privacy

| Key | Default | Effect |
|---|---|---|
| `privacy.detectNames` | `auto` | find unlisted names with `worker` (GLiNER), `model` (a local model) or `off` |
| `privacy.detectModel` | the smallest 7–15B model | the local model for detection, e.g. `llama3.1:8b` |
| `privacy.detectPlaces` | false | also find places |

An imported list takes one name per line with its other forms: `Anna Schmidt; Anna, Frau Schmidt`.
A custom pattern is a label and a regular expression: `KD-\d{6}` becomes `[CUSTOMER_NUMBER_1]`.

## 11. Rules

Rules live in `~/.myllama/rules.yaml` (Settings → Rules), a project's `rules.yaml` and a skill's
`rules.yaml` (while it's loaded). Each fires on one event, optionally only for a tool
(`tool: mcp__github__*`), a project, a skill or text matching `match:` (a regex), and does one thing:

| Event | Actions |
|---|---|
| `before_send`: the request about to go out (real values, before masking) | `block`, `rewrite`, `note` (an instruction added), `command` |
| `before_tool`: a tool call | `block` (the model is told why), `ask`, `rewrite` (its arguments), `command` |
| `after_tool`: what the tool returned | `block` (withheld), `rewrite` (e.g. redact), `command` |
| `after_answer`: the finished answer | `note` (shown under it), `command` |

A `command` runs with `sh` in `~/.myllama` and gets the event as JSON on stdin. Exit 2 says no (stderr
is the reason), or it prints `{"decision": "allow" | "deny" | "ask", "message", "arguments",
"text"}`. `sandbox: true` (or `{network: true}`) runs it in the sandbox described in §9, writing only
in the temporary folders, with a minimal environment; a skill's rules always run so, without network
(M28). `config.example/rules.yaml` has examples.

## 12. API tools

`apis.yaml` lists APIs with an OpenAPI 3 description: a name, the spec's URL or a file in
`~/.myllama`, a base URL if the spec names none, and how the key is sent (Bearer token, a header or a
URL parameter; the key itself in the Keychain). Specs from a URL are cached for offline use. GET
operations run by themselves and the others ask first. A result is the HTTP status and the body, JSON
pretty-printed, cut at 20,000 characters (at most 5 MB is read). Redirects are followed only on the
same origin. A call whose base URL is on this Mac or the local network (by its name, or by what it
resolves to) asks first, GET too, unless the entry has `local: true`, which **Always for this API**
writes (`PUT /api/ext/apis/:name/local {local}`); an API on a public address connects to public
addresses only (M28). Agent mode gets them as myllama's tools.

**Learned APIs (M46).** With web search on, a turn also offers `define_api` (a draft: name, title, base
URL, docs, auth, operations with parameters), `api_call` (try an operation; one that isn't GET or HEAD
asks first, unless `tools:` sets its `api__<name>__<op>` otherwise) and `save_api` (keep the operations
that answered 2xx, with a summary). The draft is written as `apis/<name>.yaml` (an OpenAPI 3 spec; the
version before it goes to `apis/history/<name>.v<N>.yaml`) and an `apis.yaml` entry with a `learned:`
block:

| Key | Meaning |
|---|---|
| `status` | `draft` (being learned), `pending` (in the memory inbox), `accepted`, `stale` (a call failed with 404, 405, 410 or 501), `rejected` |
| `summary`, `docs`, `keyUrl` | what it is for, the pages it came from, where a key is made |
| `conversationId` | the chat that learned it |
| `accepted` | when it was first accepted: from then on, a message that names it (its name or title, as words) gets its operations |
| `version` | 1, then one more each time it is learned again |
| `tested` | per operation: when it was last called and its HTTP status |
| `stale` | operations that failed as if the API changed |

A key the service needs is asked for in the chat and stored as `api-<name>` in the secret store. A
draft that gives a name with a stored key another origin is refused (M28).
Without agent memory, a saved API is accepted at once.

## 13. Projects, the assistant and calendars

In `project.yaml` (M45):

| Key | Default | Effect |
|---|---|---|
| `reads` | `[]` | project ids whose `memory.md`, long-term memory and knowledge graph this project's chats see, read-only; their own `reads` count too |
| `assistant.on` | false | assistant mode: answers only from the project's facts, each cited, with a report per answer |
| `assistant.online` | false | online models may answer; turning it on also turns `pseudonymize` and `mask` on, and a chat that turns either off isn't sent online |

In assistant mode the graph part comes with every message (not only with the Library on), finds
things by the message's words as well as by name, and carries a quote from each place. Facts from
the projects it reads follow under their own headings. An answer records which source numbers are
the user's facts (`params.facts`) and what was kept from an online model (`params.withheld`); the
report is a part of the answer (`assistant_report`).

`calendar.yaml`:

```yaml
calendars:
  personal:
    source: https://example.com/calendar.ics   # or a file, relative to ~/.myllama
    projects: [me]                              # "*": every chat
    online: false                               # true: its events may go to online models (masked)
```

Addresses are fetched at start and every 30 minutes (the last copy is kept for offline use in
`data/calendar/`); files are read again when they change. For a question, a calendar gives the events
of the days it names, else the next two weeks, and up to 15 events its words match (a recurring one
once, at its next occurrence), at most 30 per calendar, each cited on its own.

