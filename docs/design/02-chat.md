# 2. Chat UX

Part of the [design](../DESIGN.md).

## 2.1 Layout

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

When a document is open, the **canvas** (§12.2) takes the right-hand side (the chat narrows to a
column on the left), can be widened to a full-window overlay, or popped out into its own browser
window. The context drawer then moves to a tab inside the canvas header.

The sidebar has New chat, Projects (each opens on its chats, §3.3), chats by date, and at the
bottom Starred (§2.4), Library, Skills, Stats and Settings. The chat header carries the chat's own
settings: Canvas documents, **Mask** (names / identifiers, §11), **Agent** (folder, §1.5), System
prompt and Project. The context meter is a ring in the composer that opens the context panel.

## 2.2 User message actions

- **Copy** (raw markdown).
- **Edit** — opens inline editor; Save creates a *sibling* user node and regenerates from there.
  The old branch is kept; `‹ 1/2 ›` arrows switch between siblings.
- Per-message **model, effort, tools** chosen in the composer are stored on the node, so retries
  and branches reproduce the same settings unless changed.

## 2.3 Composer controls

- **Model selector** — grouped by provider, searchable, shows capability icons (vision, tools,
  thinking, context size) and favorites; unavailable providers greyed with reason. `Cmd+K` opens it.
- **Effort selector** — see §1.6.
- **Tools** — one menu with switches for Web search (with its "how"), Library (RAG, with folder
  scopes; the chat's setting with the project's default, §5), Calculator and each MCP server, plus
  each tool's run / ask / off policy. The button shows how many are on. Web search, Calculator and
  MCP choices are remembered per browser.
- **Research** — starts deep research (§4–10).
- **Context ring** — opens the context panel.
- **Project and system prompt** — set in the chat header, not the composer.
- **Attachments** — drag/drop, paste images, file picker (see §4).
- **Slash commands** — `/skill <name>`, `/compact [focus]`, `/system [text]` (edit the chat-level
  system prompt), `/canvas [title]`, `/remember <text>` (memory, §3.4a), `/workflow <name> key=value`
  and `/goal [--tokens N --minutes M --usd D] <goal>` (agents, ROAD.md §3 M22).
- **@-mentions** — for project documents (§12.3).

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

*Answers on the server* (M33). An answer runs apart from the request that started it
(`chat/running.ts`): `startAnswer` keeps each running answer in a registry with its events so far
(text and thinking deltas merged), and every request that follows it gets those, then the live ones,
until it ends. Switching chats, reloading or closing the tab only stops following; `POST
/api/nodes/:id/stop` aborts it, keeping the partial text. `GET /api/answers/running` lists running
answers (the sidebar puts a dot on their chats, refreshed by `answers_changed` events) and a chat's
detail names its running answer, which the page follows with `POST /api/answers/:id/follow`. So two
chats can stream at once; within one chat, the next message is queued or steers.

*Helper model* (M33). After an answer, the `helper` feature asks a small local model (`helper.model`,
by default the smallest local chat model of 7–15B, never an online one) for the chat's title after its
first answer, unless it was renamed meanwhile, and for the likely next message. Both run in the
background on the `after_answer` hook and arrive as `conversation_changed` and `next_prompt` events.
The composer shows the proposed message as its placeholder: Tab fills it in and typing replaces it.
Enter on the empty box does nothing: until v0.9 it sent the proposal, and a stray Enter sent words
the user hadn't written. A pasted image (a screenshot, not only a copied file) becomes an
attachment.

*Not built:* the slash commands `/model`, `/effort`, `/tools`, `/project`, `/research`, `/search`,
`/lib` and `/clear`; the `@file` and `@library/<folder>` mentions.

## 2.4 Assistant message actions

- **Copy** (markdown; also "copy as plain text" and per-code-block copy buttons).
- **Retry** — regenerates a sibling of this assistant node; dropdown "Retry with…" picks another
  model or effort. Siblings navigable with `‹ n/m ›`.
- **Branch** — creates a new conversation (sidebar entry, "branched from …" breadcrumb) whose
  history is the path up to and including this message. Shares the underlying nodes; no copy.
- Footer: model, tokens in/out, cost (if priced), latency, stop reason.
- Collapsible blocks for thinking, each tool call (input/output), and citations list.
- Stop button while streaming; partial output is kept with `stopReason: aborted`.
- **Open in canvas** — opens the whole answer (or one code block / section) as a document in the
  canvas (§12.2). **Save to project** — stores it as a project document (§12.3).
- **Compare** — the composer's Compare menu adds up to two models
  (`useCompare`, remembered per browser). A send then answers with the composer's model as usual;
  once its answer node exists, each other model answers as a retry of it (`POST /nodes/:id/retry`),
  streamed in parallel, so they are siblings in the tree. A message's siblings show in columns
  (`CompareGrid`); **Continue with this** switches the active leaf; when the comparison ends the
  composer model's answer stays active unless another was chosen. Any answer with versions can be
  shown side by side. Off with deep research and agent mode.
- **Voice** — dictation and read-aloud, see §2.7.
- **Star** — bookmarks the answer (`nodes.starred_at`, migration v18; `PUT /api/nodes/:id/star`). The
  sidebar's **Starred** page (`GET /api/ext/stars`) lists starred answers, newest star first, with the
  question and the chat; opening one goes to `/c/:id?node=…`, which switches to the answer's branch,
  scrolls to it and highlights it. An answer whose chat was deleted while a branch still shows it is
  listed with that branch.

## 2.5 Conversation tree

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

## 2.6 Markdown rendering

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

## 2.7 Voice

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
