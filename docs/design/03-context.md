# 3. Context management

Part of the [design](../DESIGN.md).

## 3.1 Context assembly order

Stable parts first so provider prompt caching hits:

1. **Global system prompt** — `~/.myllama/AGENTS.md`.
2. **Project modules** — enabled prompt modules of the active project, in order (§3.3).
3. **Pinned project documents** (§12.3).
4. **Skills index** — one line per skill (name + description) (§3.4).
5. **Tool definitions** (sent in the provider's tools field; counted in the meter).
6. **Chat-level system prompt** (`/system`), if any.
7. **Compaction summary** if the history was compacted (§3.5).
8. **History** — active path messages after the summary. An earlier answer's tool calls aren't
   repeated: one note in front counts them ("For this reply I used web_search 17 times…"). With a
   line per call (`[Tool: Searched the web for …]`), qwen3.8 sometimes wrote such lines as text
   instead of calling the tool, and cited sources it never fetched: 7 of 20 replays of one captured
   request, against 1 of 20 with the note and 0 of 15 with neither.
9. **Open canvas documents** — current version of each open or referenced document (§12.2).
10. **This turn's attachments / RAG block / @-mentions**.
11. **User message**.

Each segment is tagged with its source so the meter and "View context" can show it.

## 3.2 Context usage view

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

## 3.3 Projects and modular prompts

A project is a folder:

```
~/.myllama/projects/<slug>/
  project.yaml        # name, default model/effort/tools, library scopes, module order + enabled flags
  AGENTS.md           # project-level base prompt (appended after global)
  prompts/
    10-role.md
    20-style.md
    30-domain-glossary.md
  docs/               # project documents (§12.3): markdown you write or save from the canvas,
                      #   plus added files (PDF, DOCX…) with their extracted text cached next to them
```

- Modules are markdown files with optional frontmatter (`title`, `enabled`, `when: [model refs]`)
  so a module can apply only to e.g. small local models.
- Variables: `{{date}}`, `{{project.name}}`, `{{user.name}}` rendered at send time. Volatile ones (date)
  go after the last cache breakpoint so caching still works.
- The UI edits these files directly in the markdown editor (§12.1), with a live token count per
  module, drag to reorder, and an enable toggle. External edits are picked up by the file watcher.
- Chats belong to at most one project; the project's defaults apply to new chats in it.

The project page: `/p/:id` opens on the project's chats, newest first, with a search box once there
are more than 8, a line saying what new chats start with (model, effort, the privacy switches; it
links to the settings) and **New chat**. `/p/:id/settings` holds the name and description, defaults
for new chats (model, effort, mask names, mask identifiers), the prompts (`AGENTS.md` and modules in
the editor), project documents and **Delete project** (the folder moves to `~/.myllama/.trash/`; its
chats stay, outside the project). A new project and the chat header's project menu open the
settings; the sidebar opens the chats.

**Reads and the personal assistant (M45).** `project.yaml` `reads` lists projects whose memory and
knowledge graph this one's chats also see, read-only; `Projects.reads(id)` follows them down (a
hierarchy, each project once, itself left out), and extensions get it as `ctx.projects.reads`. Agent
memory widens what a chat sees (`Where.reads`, project-scoped records of those projects) but changes
only its own: `forget` refuses a read project's records and `set_attr` resolves things in the chat's
own scope. `memory.md` adds a section per read project. The knowledge graph's part adds each read
project's graph (once per graph) as a facts part under its own heading.

`assistant: {on, online}` makes a project a personal assistant (the `assistant` extension); there can
be several. The project list marks them (`ProjectSummary.kind: "assistant"`), and the sidebar shows
them in an Assistants section above Projects, whose **+** creates a project with assistant mode on.
An assistant's chats:
- get strict instructions (answer only from the facts, cite each, decline what they don't
  answer, today's date) through the `context` hook's new `instructions`.
- get the graph part with every message; it finds things by the message's content words as well as
  by name (`aboutIn`), and carries a quote from each place.
- go online only when `online` is set (`before_send` refuses otherwise), and then only masking names
  and identifiers (turning `online` on sets both project defaults).
- get an `assistant_report` part from `after_answer` (hooks may now add parts to the answer) (hooks may now add parts to the answer): which
  statements cite the user's facts (source numbers in `params.facts`), memory, only the web, or
  nothing; the entities and sources used; the model, where it ran and what was masked; and what was
  kept from an online model (`params.withheld`).

**Facts from features (M45).** Besides `graph`, a `context` contribution may carry `facts`: parts
with lines that cite `[[gN]]` within the part, sources and a `local` flag. They add up across
features; `mergeFacts` appends them to the graph part, numbering their sources on, so citations,
the sources list and the answer's details work as for the graph. A `local` part is left out when
the turn's model runs online (`ContextScope.online`) and named in `withheld`; the instructions then
tell the model what it doesn't get. The `calendar` extension is the first such source: `.ics` files
or URLs (`calendar.yaml`), each open to some projects, with recurring events expanded and the days a
question names read from its words.

## 3.4 Skills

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
  `skills.disabled`; uses are counted in `skill_usage` (migration v10).
- **Per project (M32):** `project.yaml` `skills: {off: [...], on: [...]}` turns a skill off for the
  project's chats, or on although it is off globally (`Skills.load` applies them; the project page
  lists its skills with the switches and a reset to the global one).
- **`@skill` (M32):** `@name` anywhere in a message, for an enabled skill of that name, puts the
  skill in front of the message like `/skill name` (`skillMentions`, `userMessage`); the composer's
  `@` offers the skills. A skill's scripts can run in agent mode, sandboxed (10-tools.md).
- Verified: `spec-gist` from `~/.claude/skills`, unchanged, loaded and followed with its lens files
  by qwen3.6 (tools) and by Haiku on the subscription (`LOAD_SKILL`).

## 3.4a Memory

`memory.ts`: `~/.myllama/memory.md` (all chats) and `projects/<id>/memory.md` (that project's chats),
one memory per line, HTML comments ignored. When `memory.enabled` (default on), `ContextService`
adds a `memory` segment after the skills index ("# Memory" with "About the user" and "This project"),
so the meter shows it and prompt caching keeps it in the stable prefix. Models that call tools get a
local `remember` tool (`{fact, scope: all | project}`, policy `auto`, real values even when masked);
`/remember text` in the composer and `POST /api/ext/memory` add a line; the editor opens both files
(Settings → Memory, project settings). Lines are de-duplicated case-insensitively.

**Agent memory** (the `agent-memory` extension, M37–M41, v0.7 line) sits next to memory.md, which
stays the core memory sent whole. It is a store of things, relations, typed values and facts, each
with its sources and history (scoped to the user, a project or a chat), and each turn gets a
budgeted **Recalled memory** card of what the message touches (the `context` hook's `recalled`
part, after the stable prefix). Models that call tools use `memorize`, `recall`, `relate`,
`set_attr`, `query_memory` and `forget`. After each answer a local model suggests memories from the
user's words, checked against memory.md and the store, into an inbox (M39); quiet and compacted
chats get episodes, and a project's new chat starts with "Last time in this project" (M40); unused
facts fade into an archive, deleting a chat removes what only it supported, and the store exports
as JSON and JSON-LD (M41). Design and measurements: [research/agent-memory.md](../research/agent-memory.md),
[research/memeval.md](../research/memeval.md).

*Not built:* a per-chat switch for memory.md.

## 3.5 Compaction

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

## 3.6 Token and usage statistics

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
  segments?: Record<SegmentKind, number>,      // context composition at send (§3.1)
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
   - context composition now (stacked bar, §3.2);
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
(§8) and at a used-up Stats budget.

Statistics are stored only in the local database and never leave the machine.

**Details.** Costs are computed when a call is recorded (`packages/stats/src/pricing.ts`: built-in Claude API list
prices including cache read/write rates and Haiku 5.5's long-prompt tier, or `models.yaml` pricing);
API calls recorded before a price was known are priced once at startup. Chat calls store their
context composition (`segments`, scaled to the measured total) for the growth chart. Project is
taken from the chat at query time, so moving a chat moves its usage. "Per-branch totals" are shown
as this path, the whole chat, and chats branched from it.
