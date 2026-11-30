# Myllama: User Guide

myllama is a chat app that runs on your own computer. It puts every model you use in one window:
local models through Ollama, the Claude, ChatGPT/Codex and Mistral plans you already pay for, and
the Anthropic, OpenAI and Mistral APIs. Around the chat it adds what you need for real work:
projects with their own instructions and documents, web search and deep research with checked
citations, a searchable library of your own files, a canvas for documents, tools, agents that work in
a folder, privacy masking for online models, and an honest account of what every answer cost.

This guide describes what the app does and how it works, and why it works that way. For installing,
see the [README](../README.md); for every setting and file format, the [reference](reference.md); for
the technical design, [DESIGN.md](DESIGN.md).

---

## Contents

1. [The ideas behind it](#1-the-ideas-behind-it)
2. [A tour of the window](#2-a-tour-of-the-window)
3. [Models and providers](#3-models-and-providers)
4. [Chatting](#4-chatting)
5. [What an answer can draw on](#5-what-an-answer-can-draw-on)
6. [Projects](#6-projects)
7. [What the model sees](#7-what-the-model-sees)
8. [Documents and the canvas](#8-documents-and-the-canvas)
9. [Agent mode](#9-agent-mode)
10. [Privacy and masking](#10-privacy-and-masking)
11. [Usage, cost and budgets](#11-usage-cost-and-budgets)
12. [Your data and settings](#12-your-data-and-settings)
13. [How it's built](#13-how-its-built)
14. [Limits worth knowing](#14-limits-worth-knowing)
15. [Glossary](#15-glossary)

---

## 1. The ideas behind it

**Local first.** The app is a small server on your machine (`127.0.0.1`) with a web page as its
window. Chats, files, the library index, settings and statistics live in one folder,
`~/.myllama/`. Nothing goes to an online service unless you pick an online model or turn on a tool
that needs the web. The server accepts requests only from this computer.

**One place for every model.** A local model, your Claude plan and a paid API look the same in the
chat. You can switch model in the middle of a conversation, retry an answer with another model, and
compare. Where models differ (whether they can call tools, see images, think, search the web), the
app adapts and tells you.

**Use what you already pay for.** If you have a Claude, ChatGPT or Mistral plan, myllama can chat
through it (via Claude Code, the Codex CLI or Mistral Vibe on your machine) instead of charging an
API key. These answers count toward your plan's limits and are recorded as "subscription" with no
dollar cost.

**Nothing hidden about context.** Every request is assembled from parts you can see and change:
global and project instructions, the chat's own system prompt, documents, sources, history. A meter
shows how full the model's window is before you send, and you can view the exact request.

**Answers you can check.** Sources are numbered and linked; citations are checked for consistency,
and you can ask a model to verify that each cited page really supports the sentence citing it. Each
answer records the model and settings it was made with.

**Plain files you own.** Prompts, skills, project instructions and configuration are Markdown and
YAML files. You can edit them in the app's editor or in any editor; changes on either side show up
live.

---

## 2. A tour of the window

**Opening myllama.** Starting myllama opens it in your default browser, signed in. A browser that
isn't signed in yet shows **Sign in to myllama**: the Sign in button opens myllama, signed in, in
your default browser, and the page you clicked it on follows. After that the browser stays signed in
and bookmarks work. Signing in keeps other programs on your computer off myllama. For a browser that
isn't your default one, open the link the server printed when it started (`just open` prints it too).

![A chat in the Lisbon trip project: the sidebar with projects and chats, the chat's header controls, an answer with numbered source chips, and the composer](images/chat.png)

*A chat inside a project. Left: projects, chats and the app's pages. Top: the chat's own settings. Bottom: the composer.*

- **Sidebar:** new chat, your projects (each with its chats underneath), all chats by date, and the
  app's pages: **Starred**, **Notes**, **Library**, **Skills**, **Stats** and **Settings**. It can be hidden.
- **Chat:** your messages on the right, answers on the left, rendered as Markdown with code, math,
  tables and diagrams. Under each answer is a row of actions and a stats line.
- **Header:** the chat's title (click to rename) and the chat's own settings: its canvas documents,
  **Mask** (privacy), **Agent** (a folder to work in), its **System prompt**, and its **Project**.
- **Composer:** the model picker (⌘K), thinking effort, the **Tools** menu, **Research**, the
  context meter (the ring), and attachments (paperclip, drag and drop, paste).
- **Canvas:** when an answer writes a document, it opens in a panel to the right of the chat (see
  [§8](#8-documents-and-the-canvas)).

---

## 3. Models and providers

### Kinds of provider

| Kind | Examples | You pay | Notes |
|---|---|---|---|
| **Local** | Ollama, LM Studio, other OpenAI-compatible servers on this machine | nothing | Your data stays on the machine. Speed and quality depend on your hardware and the model. |
| **API** | Anthropic, OpenAI, Mistral | per token, to the provider | You add a key in Settings → Providers. Costs show per answer. |
| **Subscription** | Claude (via Claude Code), Codex (via the Codex CLI), Mistral Vibe | your plan | Uses the program's login on this machine. Counts toward the plan's limits; no per-token cost. |

The model picker groups models by provider, shows what each can do (images, tools, thinking, context
size) and greys out providers that aren't available, with the reason ("no API key", "not logged
in"). Local models are managed in **Settings → Local models**: see what's loaded, pull new models
(also GGUF models from Hugging Face: paste the repository, pick a size), load or unload them, and
make variants (for example with a larger context).

![The model picker open over a chat, listing local Ollama models with their size, context and capability icons, and unavailable providers at the bottom with the reason](images/model-picker.png)

*The model picker (⌘K): models with what they can do, and providers that aren't set up, with why.*

### How the subscriptions are used

myllama starts the provider's own program on your machine and talks to it. To keep a chat a chat,
those programs' own tools, settings and skills are switched off, and myllama's instructions replace
theirs. myllama's own tools (library, skills, calculator, web search, your MCP servers) are offered
to them instead. API-key environment variables are removed, so a subscription answer never falls
back to API billing.

- **Claude:** answers stream with visible thinking. Each answer continues the previous answer's
  Claude Code session, so follow-ups keep Claude's earlier reasoning; retries, edits and branches
  pick up the right point in the conversation.
- **Codex:** answers arrive a message at a time. Follow-ups continue a Codex thread.
- **Mistral Vibe:** answers arrive in one piece when Vibe is done. Follow-ups continue Vibe's session.

When an answer came from another model, the history is sent as a transcript instead, so switching
models always works.

### Thinking effort

Models that think show a **Think** switch (on/off models such as most local ones) or an **effort**
menu from Low to Max (Claude, OpenAI and Mistral reasoning models, Codex, Vibe). Levels a model
doesn't support are greyed out. Thinking streams into a collapsible "Thoughts" block above the
answer.

---

## 4. Chatting

### Messages, versions and branches

A conversation is a tree, not a list. That is what makes these safe to use:

- **Edit** a message: you get a new version of it, answered again. The old version stays.
- **Retry** an answer: a new version, with the same model or another (the ⌄ next to retry).
- **‹ 1/3 ›** arrows switch between versions. Switching shows that version's latest continuation.
- **Branch** (⑂): opens a new chat that continues from that answer. The history is shared, not
  copied; deleting the original only hides it until no branch needs it.

### Queue or steer while an answer runs

You don't have to wait for a long answer (an agent at work, a research run) to finish before writing
the next thing. Type in the composer while it runs:

- **Queue** (Enter): the message waits above the composer and goes out on its own when the answer
  finishes; several wait in order. You can edit one (it moves back into the box), remove it, or
  **Steer now**. After you stop an answer, or one fails, the queue waits for you to send the next.
- **Steer** (⌘↵): the message joins the running answer. The model gets it at its next step: after
  the tool call it is making, between rounds of tool calls, or when it would stop, and carries on
  with it in the same answer. It shows in the answer as "You added …" where the model took it, and
  stays in the history. A deep research run takes it into the steps that haven't started yet and
  into the report. If the answer ends before taking it, it is queued instead, so nothing is lost.

Steering reaches Claude (subscription) mid-run; Codex and Mistral Vibe take it when their current run
ends, and the answer goes on from there.

![An answer still searching the web, with two messages above the composer: a dashed amber 'Steering' row saying it reaches the model at its next step, and a 'Next' row with a queued message and a 'Steer now' button](images/queue-steer.png)

*While an answer runs: one message steering it, one queued for afterwards.*

![The finished answer with a 'You added' note where the model took the steering message, followed by a list of museums reachable from Alfama that leaves out the Gulbenkian](images/steered-answer.png)

*The answer shows where it took your message and changed course.*

### Comparing models side by side

**Compare** in the composer lets one or two more models answer the same message. Each message is
then answered by the composer's model and those at the same time, in columns next to each other, so
you can see which handles the question best. The chat goes on from the composer model's answer;
**Continue with this** over another column switches to that one. The answers are versions of one
answer, so they stay available through the ‹ › arrows, and the columns button under any answer with
several versions (from retries, too) shows them side by side again. Comparing is off for deep
research and agent mode, which run with one model.

### Finding old chats

The magnifier at the top of the sidebar (or ⌘⇧F) searches every message and chat title. Type a few
words: every one must occur, and the last may be the start of a word ("sourdough sched"). Results
are chats, best match first, each with up to three matching messages and the words highlighted.
Opening a message takes you to it in its chat, on the right version. Your highlights and notes are
searched too (shown as **Note**), and so are chat tags.

### Memory

myllama can remember things about you across chats: that you prefer metric units, what you work on,
how you like answers. They live in `~/.myllama/memory.md`, one per line, and every chat gets them as
its own part of the context (Memory, in the meter). A project has its own memory for its chats.

- **Ask the model:** "remember that I'm vegetarian". Models that can call tools save it and show a
  "Remembered" row in the answer. Something that only matters for a project goes to the project's
  memory.
- **Yourself:** type `/remember we travel with a toddler` in the composer (in a project's chat it goes
  to the project), or edit the lists in Settings → Memory and on the project's settings page.
- **Off:** Settings → Memory turns it off; then nothing is sent and nothing is added.

Memory is sent to online models like the rest of the chat, masked if the chat masks names.

### Talking instead of typing

**Dictate:** click the microphone next to the send button and speak. The button turns red with a
timer and a ring that moves with your voice; click it again to stop. A moment later the text is in the
message box, where you can fix it and send it as usual (or, while an answer runs, queue it or steer
with it). Escape throws a recording away. The recording is transcribed on your computer with
whisper.cpp and never leaves it.

![The composer while dictating: a red button with a stop square and the time 0:04 next to the send button](images/dictate.png)

*Dictating: click the red button to stop and transcribe.*

**Read aloud:** the speaker under an answer reads it out; click it again to stop. Code, tables and
links are skipped. Unless you choose a voice, myllama picks one on your computer that speaks the
answer's language, so a German answer is read in German. With **Kokoro** set up (see below), the
automatic choice uses its neural voices for the languages Kokoro speaks (English, French, Spanish,
Italian, Portuguese, Japanese, Chinese, Hindi) and a system voice for the rest.

**Speech as a file:** with Kokoro set up, ask for a recording ("Make an audio file of someone saying,
in French: …") and the model makes a WAV on your computer. It plays in the answer; the file name
under the player downloads it.

**Talk (conversation mode):** the button next to the microphone starts a spoken conversation, hands-free.
A green bar above the composer says what is happening. Speak, then pause: myllama hears where you
stop, transcribes what you said on your computer and sends it. The answer is read aloud while it is
being written, a sentence at a time, and then it listens again.

- **Talk over an answer** that is still being written to steer it, as ⌘↵ does with typed text. The
  reading pauses until the model takes in what you said, then goes on from there. Talking over an
  answer that is only being read stops the reading and sends what you said.
- **"Stop"** on its own stops the reading.
- **Escape** or **End** finishes the conversation.

The model is told that it's a spoken conversation. It answers in the chat in plain sentences, with no
canvas documents or tables, and keeps it short unless you ask for more. Everything stays on your
computer except the message itself, which goes to the model you picked, as with typing.

![A chat in conversation mode: a story about a lighthouse keeper, a "You added: Make the keeper a cat instead." note where the spoken interruption steered it, the story going on with a grey tomcat, and the green Listening bar above the composer](images/talk.png)

*Talking over the story steered it: "Make the keeper a cat instead."*

Headphones work best. With speakers, the microphone also hears the answer being read. myllama then
needs you to be louder than the speaker, and it ignores what it hears of its own reading.

**Settings → Voice** shows whether dictation is ready, sets the language you speak (detecting it works
for a sentence or more; for a few words, set it) and which Whisper model to use, and picks the voice
and speed for reading aloud. Bigger Whisper models make fewer mistakes: the small base model may hear
"Leon" for "Lyon", small or large-v3-turbo won't. Voices marked online send the text they read to
their service; the automatic choice never uses them. On a Mac, better voices (Premium, Enhanced) can
be added in System Settings → Accessibility → Spoken Content.

**Kokoro** is a set of 54 neural voices that run on your computer, made by myllama's Python worker.
It needs two model files, kokoro-v1.0.onnx (about 310 MB) and voices-v1.0.bin (about 27 MB), from the
kokoro-onnx releases on GitHub, in `~/.cache/kokoro`. With them there, the worker installs Kokoro the
next time it starts, and Settings → Voice lists its voices. A Silero VAD model (ggml-silero-v5.1.2.bin,
about 1 MB) next to the Whisper model lets whisper skip silence and noise, so a short spoken turn
doesn't come back as an invented "Thank you."

![Settings → Voice: dictation ready with ggml-base.bin, the spoken language set to Detect it, the Whisper model found automatically, and Read aloud with the voice set to Automatic and speed 1.0×](images/settings-voice.png)

### Starring answers

The ☆ under an answer bookmarks it. **Starred** in the sidebar lists every starred answer with its
question, a few lines of the answer, and the chat it's in, newest first and searchable. Opening one
takes you to it in its chat, switches to its version if needed, and highlights it.

![The Starred page listing two starred answers with their questions, excerpts, project and chat](images/starred.png)

*The Starred page.*

### Highlights, notes and tags

Select text in an answer, or in one of your own messages, and a small bar offers five colours and
**Note…**. A colour highlights the passage; *Note…* highlights it and opens a note. The selection
takes whole words. Click a highlight later to change its colour, write or edit its note, give it
tags (`todo change-of-control`; the `#` is optional), or remove it.

![An answer with a passage highlighted in green and its note open below it: the five colours, the note "Verify lib:109 before the board memo, the id is only inferred", the tags todo and change-of-control, and Done](images/highlight.png)

*A highlight with its note and tags. The header shows the chat's colour, its first tag and "1 note".*

The tag button at the left of a chat's header gives the **chat** a colour (a dot next to it in the
sidebar) and tags of its own, and exports it: **Export with notes** downloads the chat as Markdown
with each message's highlights and notes after it.

**Notes** in the sidebar lists every highlight with its note, grouped by tag; a highlight with two
tags appears under both. Pick a tag to see only its highlights, and the chats tagged with it.
**Export** downloads what is shown as Markdown. Opening a note takes you to the passage in its chat.
Search finds notes and tags too (see *Finding old chats*).

![The Notes page: tag chips for change-of-control, deal-room, due-diligence and todo, and the highlight with its note listed under #change-of-control and under #todo](images/notes.png)

### What an answer tells you

The stats line under an answer shows the model, tokens in and out, speed, time to the first token
and, for API models, the cost. **Click it** to see how the answer was made:

- model and provider, effort, temperature, context window and output limit;
- whether web search, the library and deep research were on, and which tools were offered;
- the agent folder, if any, and what was masked;
- the full token breakdown (cached, reasoning) and every other call behind the answer, such as a
  citation check.

These details are stored with each answer, so you can always tell later how a result came about.

![The 'How this answer was made' popover under an answer: model Haiku 5.5, provider Claude (subscription), effort low, 200k context window, web search by the provider's own search, library off, and the token breakdown](images/answer-details.png)

*Click an answer's stats line to see how it was made.*

### Chat settings in the header

- **System prompt:** instructions for this chat only (also `/system your text`).
- **Project:** move the chat into or out of a project.
- **Mask:** privacy switches for this chat ([§10](#10-privacy-and-masking)).
- **Agent:** let a subscription model work in a folder ([§9](#9-agent-mode)).
- **Canvas:** the documents of this chat.

### Commands

Type these at the start of a message:

| Command | Does |
|---|---|
| `/skill name …` | puts a skill's instructions in front of this message |
| `/compact [focus]` | summarizes older turns now (optionally with what to keep) |
| `/system [text]` | sets the chat's system prompt (or opens it) |
| `/canvas [title]` | starts an empty document in the canvas |

`@name` in a message pulls in a project document that is set to *manual*.

---

## 5. What an answer can draw on

Everything an answer may use, apart from the conversation, is switched on in the composer. The
**Tools** button opens one menu with a switch for each; it shows how many are on.

![The Tools menu open above the composer with switches for Web search, Library and Calculator, and a per-tool 'Each call: runs' setting](images/tools.png)

*The Tools menu: one switch per source or tool, and whether each call runs or asks first.*

### Web search

With **Web search** on, answers cite numbered sources and list them under the answer. You choose
*how* it searches, limited to what the model can do:

- **The model's own search** (Claude, OpenAI): the provider's search tool; the model searches as
  often as it needs.
- **The model searches with your provider:** a model that can call tools uses myllama's
  `web_search` and `web_fetch`.
- **Search first, then answer:** myllama searches with your message before the model starts. This
  works with any model, including small local ones.

The search provider is set in Settings → Search: a self-hosted SearXNG, Brave or Tavily (with a
key), or DuckDuckGo and Wikipedia as key-free fallbacks. Pages are only fetched from the public
web, never from your local network.

### The library

The **Library** page indexes folders of your documents (PDF, Office, notes, text) where they are;
nothing is copied. Each file is split into passages and indexed twice, by keywords and by meaning
(with a local embedding model), and the two rankings are combined. *Try a search* shows what a model
would get.

With **Library** on in a chat, models that call tools search it themselves; others get the best
passages with your message. Citations name the **file and page**, and open the text at that page.
The Library switch belongs to the chat and is remembered; a project can turn it on for all its new
chats.

![The Library page: one indexed folder with 4 files and 5 passages, the embedding model, a search box to try, and the file list with pages, passages and the extractor used](images/library.png)

*The Library page: folders, index status, a search to try, and the files.*

![An answer that searched the library twice and answers from a quarterly report and meeting notes](images/library-answer.png)

*An answer drawing on the library. Each search shows what it looked for and how many passages it found.*

### The knowledge graph

The **Knowledge graph** page builds a map of what your library talks about: the people, organizations,
concepts, methods and terms, and how they relate (“hybrid search *uses* BM25”, “vector search *is a*
retrieval method”). Pick files, pick a model (a local one by default) and **Extract**; it runs in the
background and can be stopped and continued.

A model reads each file in parts, but only what the text really names is kept: every entity and
relation links to the file, page and sentence it came from. When the same thing turns up under two
names (“LLM” and “Large Language Model”), the page asks whether to merge them.

From the graph you can make a **glossary** (terms with definitions and sources), a **taxonomy** (what
is a kind or a part of what) and an interactive **graph** in the canvas: filter by type, find a name,
click an entity to see where it was found, and show its relations. Exports in Turtle, JSON-LD, CSV and
GraphML open it in other tools. A **schema** (types and predicates, one per line) limits what is
extracted, for a field with its own vocabulary.

With **Library** on, models that call tools can also answer from the graph (`graph_search`,
`graph_neighbors`), citing the same sources.

### Files

Attach files with the paperclip, by dropping them, or by pasting (screenshots work). PDFs become
text and tables with page markers (scanned pages are read with macOS text recognition); Word,
PowerPoint, Excel and HTML become Markdown; images go to models that can see. Click a file chip to
see exactly what the model gets. A very long document is cut at a page boundary, and models that call
tools can read the rest page by page.

### Tools and approvals

Models that can call tools may use web search, the library, a calculator, `read_attachment`, skills
and the tools of your MCP servers. For each tool you choose whether its calls **run**, **ask first**
(Allow / Deny appears in the answer) or are **off**. Every call shows in the answer and can be
expanded to see what the model got back. An answer stops calling tools after eight rounds.

### MCP servers

MCP servers add tools: a file system, your notes, an issue tracker. Set them up in Settings → MCP
(paste your Claude Desktop configuration, or edit `mcp.yaml`). Each server shows its status, tools
and log; switch it on for a chat in the Tools menu. Their tools ask first by default.

### APIs

Any web service with an OpenAPI description can become tools. In Settings → APIs you give it a name,
the address of its description, and its key (kept in the Keychain), then tick the operations a model
may use: "list notes", "add a note". Switch the API on in the Tools menu like an MCP server. Reading
runs by itself; anything that changes data asks you first.

### Rules

Rules are what myllama enforces whatever the model says. Write them in Settings → Rules (or in a
project's or a skill's `rules.yaml`): never fetch an internal host, ask before any call that writes
to an API, black out card numbers in tool results, don't send a message that contains a password,
add "check the numbers" under answers that have numbers, or run your own script to decide. A rule
that fires shows in the answer, so you always see why a call was blocked or a result changed.

![An answer that listed and added notes through an API; deleting a note was blocked, shown by a row reading Rule “Notes are never deleted” · Blocked api__notes__deleteNote](images/rule-blocked.png)

*A rule stopped the model from deleting a note; it said so and went on.*

### Skills

A skill is a folder with instructions for a kind of task (the format Claude Code uses). Only a
one-line index of your skills goes with each message; when a request matches, the model loads the
skill, and the files it refers to, as it needs them. You can also start a message with
`/skill name`. The **Skills** page lists them with how often they're used; you can write new ones
in the editor or import yours from Claude Code. myllama keeps its own skills, apart from those you
use for coding.

### Deep research

**Research** in the composer is for questions that need more than one search. When the question is
vague ("Research electric cars."), it first asks two to four questions: which region, which years, how
deep, what the report is for. Each comes with the answer it would go with, filled in; change what you
like and press **Start research**, or **Skip the questions**. Then the model plans a few
sub-questions, researches them in parallel, takes notes from the pages it reads, and writes a report
with numbered citations. The report opens in the canvas; the chat gets a short direct answer. A card
shows each step, the cost so far, and **Stop**.

A research run is a background job: it keeps going if you close the tab, saves its progress after
every step, and can be resumed after a stop, a budget limit or a restart without redoing finished
work. You can have it pause after planning so you can edit the sub-questions first. Budgets limit
time, sources and cost.

![A deep research answer: a card saying 3 sub-questions and 41 sources were researched in 58 seconds, a short direct answer in the chat, and the full report open in the canvas](images/research.png)

*Deep research: the run's card and short answer in the chat, the report in the canvas.*

### Citations and checking them

Each `[n]` in an answer becomes a chip: hover for the source, click to pin it. myllama checks the
numbers on its own: markers that point at no source are flagged, and the panel under the answer says
how many sources are cited and how many unused.

**Check citations** goes further: it reads each cited page and asks a model whether the page supports
each sentence citing it (supported, partly, not supported, couldn't verify), with the page's own
words as evidence. If the quoted evidence isn't actually in the page, the verdict is downgraded, so
the checker can't vouch with invented quotes. Chips are colored by the result.

---

## 6. Projects

A project groups chats that share instructions, documents and defaults: a thesis, a client, a trip.

- **Opening a project** shows its chats, newest first (searchable when there are many), and a line
  saying what new chats start with.

![A project's page: its name and description, Settings and New chat buttons, a line saying new chats use Haiku 5.5 at low effort, and the list of its chats](images/project-chats.png)

*A project opens on its chats.*

- **Settings** (on the project page) holds everything else:
  - name and description;
  - the model and effort for new chats;
  - defaults for new chats: **use the library**, **mask names**, **mask identifiers**;
  - **instructions**: the project's `AGENTS.md`, plus **modules**, optional prompt pieces you switch on
    and off and drag into order (a module can apply only to some models, e.g. local ones);
  - **documents** the chats can use;
  - deleting the project (its folder goes to a trash folder; its chats stay).

![Project settings: model and effort for new chats, the library and masking defaults, the AGENTS.md instructions in the editor, and two prompt modules, one limited to ollama models](images/project-settings.png)

*Project settings: defaults for new chats and the project's instructions, with modules you can switch and reorder.*

Instructions may use `{{date}}`, `{{project.name}}` and `{{user.name}}`. HTML comments in them are
notes for you and aren't sent. Each part shows how many tokens it costs per message.

**Project documents** are text files in the project's `docs/` folder, each with a mode:
**pinned** (sent with every message), **manual** (sent when a message mentions it, `@name`) or
**off**. The page warns when pinned documents take a large share of the model's window.

---

## 7. What the model sees

### The order

Every request is built in the same order, stable parts first:

1. your global instructions (`~/.myllama/AGENTS.md`, Settings → Prompt);
2. the project's instructions, its enabled modules and its pinned documents;
3. the skills index, then your memory (and the project's);
4. the chat's system prompt;
5. a summary of compacted history, if any;
6. sources (library passages, then web results), then the history;
7. your message, with open canvas documents and the documents it mentions in front of it (so they
   always show their current text and don't pile up in the history).

Keeping the stable parts first lets providers reuse their cache from one message to the next, which
makes answers faster and cheaper.

### The context meter

The ring in the composer shows how much of the model's window the next send will use. It turns amber
near the compaction threshold and red when the message won't fit. Click it for the breakdown by part
(instructions, documents, sources, history, with the largest turns), the model's window, the space
kept for the answer, **View context** (the exact request), **Compact now**, and the chat's **Stats**.

![The context panel: about 1,759 of 200,000 tokens used, a bar with the auto-compact threshold, and a breakdown into Claude Code's own prompt and tools, canvas instructions and history](images/context.png)

*The context panel, opened from the ring in the composer.*

The numbers are exact for Anthropic models (counted by the provider) and estimates for the rest,
corrected after each answer by what the provider reported. For subscription models, the program's
own prompt and tools show as a separate part, so your own parts aren't inflated.

### Compaction

When a chat gets long, older turns are summarized (goals, decisions, facts, files, open questions)
and the summary is sent instead; the last four turns always go word for word. This happens
automatically before a message would pass 80% of the window, or when you ask. Nothing is deleted: a
"Compacted here" divider shows the summary, and editing or retrying older messages still works.

Some things must never be summarized away. Start a line of your message with `rule:` ("rule:
amounts in EUR, never USD"), or mark a message **Keep** with the pin under it: summaries carry it on
word for word, however many times the chat is compacted. A project can say what its summaries must
keep (amounts, deadlines, parties…), how long they may be and which model writes them, on its
settings page under Context.

### Reading documents in parts

Pinning whole documents is simple, but a folder of 500 contracts doesn't fit. In a project's settings
(Context → documents), or per chat in the Tools menu, documents can instead go **in parts, by
handle**: the model sees their names and sizes, looks at a document's outline, and reads only the
sections or pages the question needs. **Hybrid** sends small documents whole and big ones in parts.
Each answer has a reading budget, and a chip under it shows what it pulled: every search and read,
with its size.

![The trace of an answer over a 500-file deal room: the question, four library searches of about 4,600 tokens each and a document list, then the answer; 19,029 of 20,000 tokens, by handle](images/retrieval-trace.png)

*What one answer pulled from a deal room of 500 files, instead of all of them.*

Pages the model opens on the web are kept in the chat's scratch store and read back in parts too, and
it can keep notes there. For a long reading job, it can hand the step to a helper with its own
context (a sub-chat) and get back only the result.

---

## 8. Documents and the canvas

When an answer's main result is a deliverable (a report, a letter, a spec, code, an HTML page, a CSV
table, an SVG or a diagram), the model writes it as a **document**. It streams into the canvas next
to the chat, and the chat gets a short note and a card. You can also open any answer or code block
in the canvas, or start an empty document.

![A packing list written as a document: the chat on the left with a short note and a document card, the canvas on the right with Preview, Edit, Split and Diff views, version v1, Save to project and Export](images/canvas.png)

*A document in the canvas, next to the chat that wrote it.*

- **Versions:** every change is a version. Model edits change only the parts they need to. Your own
  typing saves as one version per editing session. Step through versions, see a **Diff**, or
  **Restore** an old one. Versions follow the chat's branches.
- **Views:** Preview, Edit, Split and Diff. HTML runs in a sandbox with no network; CSV shows as a
  table; SVG and diagrams render.
- **Notebooks:** ask for a notebook ("Write a notebook that charts the attached sales.csv") and the
  model writes Markdown with Python cells. Each cell has ▶; **Run all** runs them in order. Python
  runs in your browser (Pyodide, loaded from the internet the first time), shut off from the network
  and your files: it sees only the files attached to the chat, at `/data/<name>`. Tables, printed
  text, charts and errors show under each cell and are kept with the version, so an older version
  still shows what it gave. Edit cells like any document; **Restart** clears Python's variables.
- **Working with the model:** select text to **Ask** about it, **Edit with instruction** (only that
  part changes), or **Explain**. Open documents are part of the chat's context, and the model is told
  when you edited them.
- **Space:** full-window, or its own browser window (kept in sync).
- **Export:** Markdown, HTML, Word, PDF, or the file itself. **Save to project** copies it into the
  project's documents and keeps that file updated.

All prompt and settings files open in the same Markdown editor: Source, Split and Preview views,
find and replace, an outline, token counts, autosave, and a history of the last 50 saves.

---

## 9. Agent mode

**Agent** in the header lets a subscription model work in a folder you choose: read files, edit
them, run commands. The folder's own `CLAUDE.md` or `AGENTS.md` applies, and the composer shows where
it is working.

- **Claude** uses its core tools (read, edit, write, shell, search). Reading runs freely; edits and
  other commands appear in the answer as a diff or a command line with **Allow / Deny** before they
  run. *Accept edits* lets edits through and still asks before commands.
- **Codex** works in a sandbox that can only change files inside the folder and has no network;
  each command and change shows as it happens.
- **Mistral Vibe** can't ask while it runs: with *ask*, calls that need approval are refused and
  listed at the end; *accept edits* allows file edits.

- **Any other model that calls tools** (a local model, an API) gets myllama's own tools for the
  folder: list, read and search files (by themselves), and write, edit and run commands (after you
  allow them, with a diff for edits).

Agent mode is set per chat and kept on branches. Sessions resume per folder.

**Files** in the header opens the folder beside the chat: its files (click one to read it), the
commands the agent ran with their output, and a box to run your own.

![An agent chat with the workspace pane open on its Commands tab: the agent's blocked "ls ~/Documents" marked not run with the guardrail's reason, then its "ls" with the five contract files](images/workspace.png)

*The workspace pane: what the agent ran, including the command a guardrail stopped.*

**Bigger jobs.** A model can hand a step to a helper with its own context, or the same task to one
helper per file ("summarize each of these 50 contracts"); only the results come back. Start a message
with `/goal` ("/goal --minutes 10 make the tests pass") and the model keeps working with its tools
until the goal is reached or its budget runs out, then says which.

**Workflows** are fixed recipes in a YAML file: list the files, summarize each, write a report. Type
`/workflow` to pick one; it runs the same steps every time, each shown in the answer.

**Guardrails** keep every agent inside its folder, whatever the model says: reading or writing
elsewhere, `ls ~/Documents`, `cd ..`, `sudo` or piping a download into a shell are stopped, and the
answer shows why. You can add folders, forbid or allow commands, limit which websites are used, and
cap what one answer may spend in tokens, minutes or dollars (Settings → General → Guardrails).

---

## 10. Privacy and masking

Online models see what you send them. The **Mask** menu in a chat's header has two switches that
replace sensitive values with placeholders before anything leaves your machine, and put the real
values back in the answer:

- **Names:** the people, organizations and places in your list (Settings → Privacy), each with the
  other forms it's written in. "Anna Schmidt" and "Frau Schmidt" both become `[PERSON_1]`, the same
  placeholder every time.
- **Identifiers:** email addresses, phone numbers, IBANs and card numbers (checked by their
  checksums), optionally IP addresses, and your own patterns (e.g. a customer number). The same
  value always gets the same placeholder, however it's written.

![The Mask menu in a chat's header with the Names switch (2 names from your list) and the Identifiers switch (email addresses, phone numbers, IBANs, card numbers) both on](images/mask-menu.png)

*The Mask menu: a switch for names and one for identifiers.*

![View context for a masked chat: the user's message is sent as 'Draft a short email to [PERSON_1] at [ORG_1] ([EMAIL_1], [PHONE_1])' and the earlier answer also uses [PERSON_1]](images/view-context.png)

*View context shows what actually goes to the model. The chat shows the real names; the model sees placeholders.*

Masking covers everything sent for that chat: messages, history, instructions, attachments,
documents, library passages, tool results, summaries, deep research and citation checks. Tools on
your machine get the real values; web searches and MCP servers get placeholders. **View context**
shows exactly what is sent. Local models always get the real text.

**Names that aren't on your list** are found too. Before anything goes to an online model, the new
text is searched for people and organizations on your computer, by a local model or, if you install
it, GLiNER (a small model made for finding names). Each name found gets its own placeholder, kept in
every chat, and the chat tells you above the composer what it masked. **Add to list** moves a name to
your list, with the same placeholder; **Don't mask** sends it as written from then on (for a public
company, say). Settings → Privacy lists every name found and sets how they're found, or turns it off.
Detection can miss a name, so the list is still what's sure to be masked.

![A chat with names masked: above the composer, a green notice says a name that isn't on the list was found and masked, Kathrin Lenz → [PERSON_4], with Add to list and Don't mask](images/names-found.png)

*A name found in the message and masked; the model saw [PERSON_4].*

A local model can also **suggest names for your list** from a chat, a pasted text or a document;
you choose which to add. That text never goes online. The switches can be set per chat and as
defaults per project.

![Settings, Privacy tab: the identifier patterns with examples, a box for your own patterns and for trying a text, and the names list with other forms, kind and placeholder](images/settings-privacy.png)

*Settings → Privacy: patterns, your own patterns, a box to try a text, and the names list.*

Masking doesn't cover images or files an agent reads itself. Listed names are also caught with a
genitive s ("Annas" → `[PERSON_1]s`); other forms need adding as aliases.

---

## 11. Usage, cost and budgets

Every model call is recorded on your machine: answers, and the calls you don't see (research steps,
compaction, citation checks). Each record has the tokens the provider reported, the price at the
time, the speed, and how full the context was.

- **Per answer:** the stats line and its details.
- **Per chat:** the context meter's **Stats**: totals for the path you see and the whole chat
  (retries count too), cache hit rate, and a chart of how the context grew.
- **The Stats page:** tokens or cost per day by provider or model; tables by provider, model, chat
  and project; local model speed by context size; filters and CSV/JSON export.
- **Prices:** Claude API prices are built in; others can be set per model. Subscription and local
  answers have no per-token cost.
- **Budgets:** daily or monthly limits for all API use, one provider or one project. The composer
  warns before a message that would go over one, and deep research stops at a used-up budget.

![The Stats page: total tokens, API cost, calls and cache hit rate; a chart of tokens per day by provider; tables by provider and by model](images/stats.png)

*The Stats page.*

---

## 12. Your data and settings

Everything is in `~/.myllama/`:

| Path | What |
|---|---|
| `data/myllama.db` | chats, documents, usage, the library index, research jobs, stars |
| `data/files/` | attachments (stored once by content) and their extracted text |
| `AGENTS.md` | your global instructions |
| `memory.md` | what every chat knows about you (projects have their own) |
| `projects/<name>/` | a project: `project.yaml`, `AGENTS.md`, `prompts/`, `docs/`, `skills/` |
| `skills/` | your skills |
| `config.yaml`, `providers.yaml`, `models.yaml` | general settings, providers, per-model overrides |
| `mcp.yaml`, `pseudonyms.yaml` | MCP servers; names and patterns to mask |
| `rules.yaml`, `apis.yaml` | rules around every chat turn; APIs that become tools |
| `workflows/` | workflows (`/workflow name`) |

**Settings** has tabs for General, Prompt, Memory, Voice, Providers, Models, Local models, Search,
MCP, APIs, Other apps, Privacy, Rules, Services and Files. **Other apps** lets an editor or a script use
myllama's models through an OpenAI-compatible API (`http://localhost:7331/v1`): add the app, copy its
key (shown once) and give the app that address and key; its requests get its project's prompt and
masking, and what it used shows there. **Services** also has *Sign other browsers out*: every other browser has to
sign in again. **Services** shows the programs myllama works with (the Python
worker, MCP servers, whisper.cpp, Ollama, the Claude, Codex and Vibe apps) and whether each is
running, with a Restart button for the ones myllama starts; below them, the features myllama is made
of and its extensions (memory, voice, highlights and notes, starred answers, deep research, API
tools). An optional one can be turned off there: it stops at once, and its buttons and pages go when
you reload the page; turning it on again may need a restart of myllama, which the row says. Each edits these same files, keeping your comments; you can also edit them by hand and the
app picks the change up at once. A file with a mistake isn't applied: the last good version stays in
use and Settings shows the error.

**API keys** are stored in the macOS Keychain; the files only hold a reference, and keys never reach
the browser. The [reference](reference.md) lists every key of these files and the environment
variables.

---

## 13. How it's built

```
 browser (the window)                your machine                          outside
┌──────────────────┐   HTTP + SSE   ┌──────────────────────────┐
│ React app        │ ─────────────▶ │ myllama server (Node)    │ ──▶ Ollama (local models)
│ chat, canvas,    │ ◀───────────── │  context assembly, meter │ ──▶ Claude Code / Codex / Vibe
│ settings, stats  │   live updates │  privacy masking         │       (your plans, local programs)
└──────────────────┘                │  tools, MCP, skills      │ ──▶ Anthropic / OpenAI / Mistral APIs
                                    │  library index, research │ ──▶ web search provider
                                    │  SQLite in ~/.myllama    │
                                    └────────────┬─────────────┘
                                                 │
                                    extraction worker (Python): PDF tables, Office, OCR
```

- **One server, one database.** The server holds all state in a SQLite file and serves the page.
  Several windows stay in sync through a live event stream.
- **A conversation is a tree** of messages. Versions and branches are just different paths
  through it, which is why nothing you edit or retry is ever lost.
- **Every provider behind one interface.** Each provider is an adapter that turns a common request
  into the provider's format and its stream back into common events (text, thinking, tool calls,
  usage). The chat doesn't need to know which model it's talking to.
- **Privacy sits in front of the providers.** Masking wraps the call to an online model, so
  everything that goes through it is covered, and answers are restored on the way back.
- **Context is assembled, not accumulated.** Each request is rebuilt from its parts, so the meter,
  **View context** and compaction all describe exactly what is sent.
- **Files over forms.** Settings, prompts and skills are text files, edited in place with comments
  kept, so you can version them, share them or edit them anywhere.

---

## 14. Limits worth knowing

- Only one answer streams at a time; queue or steer the next message while it runs.
- Chat titles are the first line of the first message.
- Memory is only what you or the model saved; it doesn't draw on past chats by itself. Search finds
  words, not meaning.
- **Providers:** the Anthropic and OpenAI adapters are tested against recorded stream formats and the
  OpenAI one against Ollama, not yet against the live APIs; the Mistral API and Vibe were built from
  their documentation and tested with stand-ins. Earlier thinking isn't replayed to Claude: history
  goes as text. Codex answers arrive a message at a time and Vibe answers in one piece, without
  visible thinking; agent mode for both can't ask before each command. Codex reads your
  `~/.codex/config.toml`, including its MCP servers.
- **Files and images:** long attachments are cut and read by page, not indexed like library files.
  Models can't listen to sound files. Generating or editing images isn't built (Ollama here refuses
  image models); speech is the only audio myllama makes.
- **Voice:** conversation mode was tested with recorded speech, not yet with a live microphone and
  speakers in one room; with speakers, speak up, or use headphones. Kokoro doesn't speak German or
  Dutch (a system voice does).
- **Skills and MCP:** a skill's switch applies everywhere, its scripts never run, and `@skill` isn't
  built (use `/skill name`). MCP brings tools only: no resources, prompts, sampling or OAuth sign-in
  (use a token header).
- **Masking** catches listed names (with a genitive s) and the names detection finds, which can miss
  some; it doesn't catch street addresses or birth dates, images, or files an agent reads itself.
  **View context** shows names found in earlier sends, not yet those in the draft.
- **Deep research** runs on the chat's model, doesn't check every claim by itself (use **Check
  citations**), and asks clarifying questions only before a run starts.
- **Agent mode** shows edits per tool call, with no file browser or diff of the whole folder.
- **Library** search has no reranker and no per-folder scopes in the composer; project documents
  can't be indexed for search (pin them, mention them, or put them in the library).
- **Local models:** there's no search of the Ollama library and no pushing to a registry.
- **Stats:** costs haven't been compared with the providers' dashboards, Claude Code's usage limits
  aren't shown, and answers from before M6 show their context as one "history" area.
- **Notebooks** load Pyodide from cdn.jsdelivr.net the first time; the model doesn't see cell
  outputs, and only the chat's attached files are handed in.
- **Canvas:** the model can't ask before creating a document, an edit it can't apply is reported
  rather than retried, and the pop-out window shows saved versions, not the live stream.
- **Editor and context:** AI commands on a selection (⌘K), pasting images and a YAML mode aren't
  built; the context drawer can't leave a part out for one turn, and switching models doesn't preview
  another tokenizer. Unusual amounts like "$5 per month" can be read as math.

### What's planned

The milestones are in [ROAD.md](ROAD.md) §5: research and knowledge next (agent memory, entities and
relations, ontologies, a research workspace, a deal-room template), then privacy for images and
addresses, retrieval quality, image generation and polish, and last a security review and a check
against the live provider APIs.

---

## 15. Glossary

| Term | Meaning |
|---|---|
| **Answer details** | the model, settings and usage stored with each answer; click its stats line |
| **Branch** | a new chat that shares the history up to an answer |
| **Canvas** | the document panel next to the chat |
| **Compaction** | replacing older turns with a summary to free context |
| **Context window** | how much text a model can take in one request |
| **Effort** | how much a model thinks before answering |
| **Library** | your indexed folders of documents |
| **MCP** | Model Context Protocol: a standard way to give models tools |
| **Masking** | replacing names and identifiers with placeholders for online models |
| **Module** | an optional piece of a project's instructions |
| **Skill** | instructions for a kind of task, loaded when needed |
| **Subscription provider** | a model used through your plan's program on this machine (Claude Code, Codex, Vibe) |
| **Version** | one of several edits of a message or retries of an answer (‹ 1/3 ›) |
