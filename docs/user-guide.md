# Myllama: User Guide

myllama is a chat app that runs on your own computer. It puts every model you use in one window:
local models through Ollama, the Claude, ChatGPT/Codex and Mistral plans you already pay for, and
the Anthropic, OpenAI and Mistral APIs. Around the chat it adds what you need for real work:
projects with their own instructions and documents, web search and deep research with checked
citations, a searchable library of your own files and a knowledge graph built from it (with a wiki
the model keeps), long-term memory that suggests what to remember and recalls it when it matters, a
canvas for documents, tools, agents that work in a folder, privacy masking for online models (also
in images), and an honest account of what every answer cost.

This guide is ordered by topic: what you want to do, and what myllama offers for it. Each topic ends
with its limits. For installing, see the [README](../README.md); for every setting and file format,
the [reference](reference.md); for the technical design, [DESIGN.md](DESIGN.md).

---

## Contents

**Getting started**
1. [The ideas behind it](#1-the-ideas-behind-it)
2. [Opening myllama and finding your way](#2-opening-myllama-and-finding-your-way)
3. [Choosing a model](#3-choosing-a-model)

**Working in a chat**

4. [Conversations](#4-conversations)
5. [Talking instead of typing](#5-talking-instead-of-typing)
6. [Documents and the canvas](#6-documents-and-the-canvas)

**Answers from your sources**

7. [Web, files and your library](#7-web-files-and-your-library)
8. [The knowledge graph](#8-the-knowledge-graph)
9. [Deep research](#9-deep-research)
10. [Checking an answer](#10-checking-an-answer)

**Organizing and remembering**

11. [Projects](#11-projects)
12. [Finding and marking things](#12-finding-and-marking-things)
13. [What the model sees and remembers](#13-what-the-model-sees-and-remembers)

**Letting models act**

14. [Tools, skills and rules](#14-tools-skills-and-rules)
15. [Agents](#15-agents)

**Staying in control**

16. [Privacy and masking](#16-privacy-and-masking)
17. [Usage, cost and budgets](#17-usage-cost-and-budgets)
18. [Settings and your files](#18-settings-and-your-files)

**Background**

19. [How it's built](#19-how-its-built)
20. [What's planned](#20-whats-planned)
21. [Glossary](#21-glossary)

---

# Getting started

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
global and project instructions, the chat's own system prompt, memory, documents, sources, history.
A meter shows how full the model's window is before you send, and you can view the exact request.

**Answers you can check.** Sources are numbered and linked; citations are checked for consistency,
and you can ask a model to verify that each cited page really supports the sentence citing it. Each
answer records the model and settings it was made with.

**Plain files you own.** Prompts, skills, project instructions and configuration are Markdown and
YAML files. You can edit them in the app's editor or in any editor; changes on either side show up
live.

---

## 2. Opening myllama and finding your way

**Opening myllama.** Starting myllama opens it in your default browser, signed in. A browser that
isn't signed in yet shows **Sign in to myllama**: the Sign in button opens myllama, signed in, in
your default browser, and the page you clicked it on follows. After that the browser stays signed in
and bookmarks work. Signing in keeps other programs on your computer off myllama, and so do pages
that other programs serve on your Mac: myllama answers only its own pages. For a browser that isn't
your default one, open the link the server printed when it started: it works once, within ten
minutes. `just open` opens a new one in the default browser.

![A chat in the Lisbon trip project: the sidebar with projects and chats, the chat's header controls, an answer with numbered source chips, and the composer](images/chat.png)

*A chat inside a project. Left: projects, chats and the app's pages. Top: the chat's own settings. Bottom: the composer.*

- **Sidebar:** new chat, search, your projects (each with its chats underneath), all chats by date,
  and the app's pages: **Memory graph**, **Knowledge graph**, **Starred**, **Notes**, **Library**,
  **Skills**, **Stats** and **Settings**. It can be hidden.
- **Chat:** your messages on the right, answers on the left, rendered as Markdown with code, math,
  tables and diagrams. Under each answer is a row of actions and a stats line.
- **Header:** the chat's title (click to rename) and the chat's own settings: its tags and colour,
  its canvas documents, **Mask** (privacy), **Agent** (a folder to work in), its **System prompt**
  (also `/system your text`), and its **Project**.
- **Composer:** the model picker (⌘K), thinking effort, the **Tools** menu, **Research**,
  **Compare**, the context meter (the ring), attachments (paperclip, drag and drop, paste), and the
  microphone and **Talk** buttons.
- **Canvas:** when an answer writes a document, it opens in a panel to the right of the chat (see
  [Documents and the canvas](#6-documents-and-the-canvas)).

---

## 3. Choosing a model

### Kinds of provider

| Kind | Examples | You pay | Notes |
|---|---|---|---|
| **Local** | Ollama, LM Studio, other OpenAI-compatible servers on this machine | nothing | Your data stays on the machine. Speed and quality depend on your hardware and the model. |
| **API** | Anthropic, OpenAI, Mistral | per token, to the provider | You add a key in Settings → Providers. Costs show per answer. |
| **Subscription** | Claude (via Claude Code), Codex (via the Codex CLI), Mistral Vibe | your plan | Uses the program's login on this machine. Counts toward the plan's limits; no per-token cost. |

The model picker (⌘K) groups models by provider, shows what each can do (images, tools, thinking,
context size) and greys out providers that aren't available, with the reason ("no API key", "not
logged in"). You can switch model at any point in a chat.

![The model picker open over a chat, listing local Ollama models with their size, context and capability icons, and unavailable providers at the bottom with the reason](images/model-picker.png)

*The model picker (⌘K): models with what they can do, and providers that aren't set up, with why.*

### Local models

**Settings → Ollama** manages the models Ollama runs on this machine: see what's loaded, pull new
models (also GGUF models from Hugging Face: paste the repository, pick a size), load or unload them,
and make variants (for example with a larger context). **Search Ollama** and **Search Hugging Face** next to the two pull
fields open the model search on the site, for what you typed.

### Chatting through your plans

The subscription providers are extensions you add yourself (`just extension add claude-code`,
`codex` or `vibe`, then restart). Settings → Providers shows the provider's terms and asks you to
accept them before the first use; the terms decide whether using your plan this way is allowed.

myllama then starts the provider's own program on your machine and talks to it. To keep a chat a
chat, those programs' own tools, settings and skills are switched off, and myllama's instructions
replace theirs. myllama's own tools (library, skills, calculator, web search, your MCP servers) are
offered to them instead. API-key environment variables are removed, so a subscription answer never
falls back to API billing.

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

### Comparing models side by side

**Compare** in the composer lets one or two more models answer the same message. Each message is
then answered by the composer's model and those at the same time, in columns next to each other, so
you can see which handles the question best. The chat goes on from the composer model's answer;
**Continue with this** over another column switches to that one. The answers are versions of one
answer, so they stay available through the ‹ › arrows, and the columns button under any answer with
several versions (from retries, too) shows them side by side again. Comparing is off for deep
research and agent mode, which run with one model.

### Limits

- The Anthropic and OpenAI adapters are tested against recorded stream formats and the OpenAI one
  against Ollama, not yet against the live APIs; the Mistral API and Vibe were built from their
  documentation and tested with stand-ins.
- Earlier thinking isn't replayed to Claude: history goes as text. Codex answers arrive a message at
  a time and Vibe answers in one piece, without visible thinking. Codex reads your
  `~/.codex/config.toml`, including its MCP servers.
- There's no search of the Ollama library and no pushing to a registry.
- Generating or editing images isn't built (Ollama here refuses image models).

---

# Working in a chat

## 4. Conversations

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

### Answers keep running

An answer runs on the server, not in the page. Switch to another chat, start a second answer there,
reload or close the tab: the first one goes on. The sidebar marks a chat whose answer is still being
written with a dot, and opening it (or reloading) shows the answer where it has got to and follows it
to the end. Only **Stop** ends an answer early; what it wrote so far is kept.

### Titles and the next message

After a chat's first answer, a small local model (the *helper*) gives the chat a short title, unless
you have renamed it already. After each answer it also guesses what you'll likely write next; the
guess shows in gray in the empty composer. **Tab** puts it in the box, where **Enter** sends it, and
typing anything replaces it. Enter on the empty box sends nothing. Both run after the answer, so nothing waits for them, and
neither ever uses an online model. Settings → General → Helper model picks the model (by default the
smallest local chat model of 7 to 15 billion parameters) and switches titles or the guess off.

![An answer still searching the web, with two messages above the composer: a dashed amber 'Steering' row saying it reaches the model at its next step, and a 'Next' row with a queued message and a 'Steer now' button](images/queue-steer.png)

*While an answer runs: one message steering it, one queued for afterwards.*

![The finished answer with a 'You added' note where the model took the steering message, followed by a list of museums reachable from Alfama that leaves out the Gulbenkian](images/steered-answer.png)

*The answer shows where it took your message and changed course.*

### Commands

Type these at the start of a message:

| Command | Does |
|---|---|
| `/skill name …` | puts a skill's instructions in front of this message |
| `/remember text` | saves a memory (in a project's chat, to the project) |
| `/compact [focus]` | summarizes older turns now (optionally with what to keep) |
| `/system [text]` | sets the chat's system prompt (or opens it) |
| `/canvas [title]` | starts an empty document in the canvas |
| `/goal …` | keeps an agent working until a goal is reached ([Agents](#15-agents)) |
| `/workflow [name]` | runs a fixed workflow ([Agents](#15-agents)) |

`@name` in a message pulls in a project document that is set to *manual*.

### Limits

- Within one chat, one answer runs at a time; queue or steer the next message while it runs.
- Without a local chat model, titles stay the first line of the first message and no next message
  is proposed.
- Unusual amounts like "$5 per month" can be read as math.

---

## 5. Talking instead of typing

Everything you say is transcribed on your computer with whisper.cpp; only the resulting message goes
to the model you picked, as with typing.

**Dictate:** click the microphone next to the send button and speak. The button turns red with a
timer and a ring that moves with your voice; click it again to stop. A moment later the text is in the
message box, where you can fix it and send it as usual (or, while an answer runs, queue it or steer
with it). Escape throws a recording away.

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
stop, transcribes what you said and sends it. The answer is read aloud while it is being written, a
sentence at a time, and then it listens again.

- **Talk over an answer** that is still being written to steer it, as ⌘↵ does with typed text. The
  reading pauses until the model takes in what you said, then goes on from there. Talking over an
  answer that is only being read stops the reading and sends what you said.
- **"Stop"** on its own stops the reading.
- **Escape** or **End** finishes the conversation.

The model is told that it's a spoken conversation. It answers in the chat in plain sentences, with no
canvas documents or tables, and keeps it short unless you ask for more.

![A chat in conversation mode: a story about a lighthouse keeper, a "You added: Make the keeper a cat instead." note where the spoken interruption steered it, the story going on with a grey tomcat, and the green Listening bar above the composer](images/talk.png)

*Talking over the story steered it: "Make the keeper a cat instead."*

Headphones work best. With speakers, the microphone also hears the answer being read. myllama then
needs you to be louder than the speaker, and it ignores what it hears of its own reading.

### Setting up voice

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

### Limits

- Conversation mode was tested with recorded speech, not yet with a live microphone and speakers in
  one room; with speakers, speak up, or use headphones.
- Kokoro doesn't speak German or Dutch (a system voice does).
- Models can't listen to sound files; speech is the only audio myllama makes.

---

## 6. Documents and the canvas

When an answer's main result is a deliverable (a report, a letter, a spec, code, an HTML page, a CSV
table, an SVG or a diagram), the model writes it as a **document**. It streams into the canvas next
to the chat, and the chat gets a short note and a card. You can also open any answer or code block
in the canvas, or start an empty document (`/canvas`).

![A packing list written as a document: the chat on the left with a short note and a document card, the canvas on the right with Preview, Edit, Split and Diff views, version v1, Save to project and Export](images/canvas.png)

*A document in the canvas, next to the chat that wrote it.*

- **Versions:** every change is a version. Model edits change only the parts they need to. Your own
  typing saves as one version per editing session. Step through versions, see a **Diff**, or
  **Restore** an old one. Versions follow the chat's branches.
- **Views:** Preview, Edit, Split and Diff. HTML runs in a sandbox with no network; CSV shows as a
  table; SVG and diagrams render; a knowledge graph shows as a graph you can explore
  ([The knowledge graph](#8-the-knowledge-graph)).
- **Working with the model:** select text to **Ask** about it, **Edit with instruction** (only that
  part changes), or **Explain**. Open documents are part of the chat's context, and the model is told
  when you edited them.
- **Ask first:** with Settings → General → **Documents in the canvas** set to *ask*
  (`canvas.auto: ask`), a new document
  stays in the answer as a card you can read while it is written; **Open in canvas** makes it a
  document (v1), after which the card says **Show in canvas**. Edits to documents already open still
  go straight to the canvas.
- **Space:** full-window, or its own browser window (kept in sync).
- **Export:** Markdown, HTML, Word, PDF, or the file itself. **Save to project** copies it into the
  project's documents and keeps that file updated.

### Notebooks

Ask for a notebook ("Write a notebook that charts the attached sales.csv") and the model writes
Markdown with Python cells. Each cell has ▶; **Run all** runs them in order. Python runs in your
browser (Pyodide, loaded from the internet the first time), shut off from the network and your files:
it sees only the files attached to the chat, at `/data/<name>`. Tables, printed text, charts and
errors show under each cell and are kept with the version, so an older version still shows what it
gave. Edit cells like any document; **Restart** clears Python's variables.

### The editor

All prompt and settings files open in the same Markdown editor: Source, Split and Preview views,
find and replace, an outline, token counts, autosave, and a history of the last 50 saves.

- **⌘K on a selection** in the canvas's editor asks for an instruction ("shorter", "add the length
  in km") and shows the chat model's rewrite under it, masked like the chat; **Replace** (⌘↵) puts
  it in, Esc closes it.
- **YAML files** (`config.yaml`, `mcp.yaml`, `rules.yaml` and the others in Settings → Files) open in
  a YAML mode with colors and no Markdown tools. Saving checks the file first; a problem is named
  with its line ("line 5: canvas.auto: …") and nothing is saved.

### Limits

- An edit the model can't apply is reported rather than retried, and the pop-out window shows saved
  versions, not the live stream.
- Notebooks load Pyodide from cdn.jsdelivr.net the first time; the model doesn't see cell outputs,
  and only the chat's attached files are handed in.
- ⌘K works in the canvas only, and rewrites only: there are no ready-made commands (Shorten, Fix
  grammar) and no side-by-side diff. Images can't be pasted into the editor (they can into the
  chat's composer).

---

# Answers from your sources

Everything an answer may use, apart from the conversation, is switched on in the composer. The
**Tools** button opens one menu with a switch for each; it shows how many are on.

![The Tools menu open above the composer with switches for Web search, Library and Calculator, and a per-tool 'Each call: runs' setting](images/tools.png)

*The Tools menu: one switch per source or tool, and whether each call runs or asks first.*

## 7. Web, files and your library

### Web search

With **Web search** on, answers cite numbered sources and list them under the answer. You choose
*how* it searches, limited to what the model can do:

- **The model's own search** (Claude, OpenAI): the provider's search tool; the model searches as
  often as it needs.
- **The model searches with your provider:** a model that can call tools uses myllama's
  `web_search` and `web_fetch`. A page is read as its main text, without menus, cookie banners or
  footers, with headings, tables and code kept; a linked PDF or Office file is read like an
  attachment.
- **Search first, then answer:** myllama searches with your message before the model starts. This
  works with any model, including small local ones.

The search provider is set in Settings → Search: a self-hosted SearXNG, Brave or Tavily (with a
key), or DuckDuckGo and Wikipedia as key-free fallbacks. Pages are only fetched from the public
web, never from your local network.

A page whose address the model wrote itself (no message, search result or page in the chat named it)
waits for **Allow**: its address could carry what's in the chat to whoever runs the site. Setting
*Read web pages* to run in the Tools menu reads such pages without asking.

### Attached files

Attach files with the paperclip, by dropping them, or by pasting (screenshots work). PDFs become
text and tables with page markers (scanned pages are read with macOS text recognition); Word,
PowerPoint, Excel and HTML become Markdown; images go to models that can see. Click a file chip to
see exactly what the model gets. A very long document is cut at a page boundary, and models that call
tools can read the rest page by page. It is also indexed like a library file, for this chat only, so
the passages a question needs are found in it even with the Library switch off.

**Sound files** you attach (WAV, MP3, M4A, OGG, FLAC, Opus) are transcribed on your Mac with Whisper,
the same whisper.cpp and model as dictation, and the model gets the words, marked as a transcript.
Without dictation set up (Settings → Voice), the file stays a sound file the model can't hear.

### The library

The **Library** page indexes folders of your documents (PDF, Office, notes, text) where they are;
nothing is copied. Each file is split into passages and indexed twice, by keywords and by meaning
(with a local embedding model), and the two rankings are combined. *Try a search* shows what a model
would get.

With **Library** on in a chat, models that call tools search it themselves; others get the best
passages with your message. A small model on your Mac then rereads the best 30 passages and puts the
ones that answer the question first (Settings → Library → **Reranker**; the first use installs it,
about 1 GB with PyTorch). On a 30-question test it brought the right passage into the top five for 87% of the
questions instead of 77%, and to the top for 63% instead of 43%, for under a second per search. Citations name the **file and page**, and open the file's text at the
passage, highlighted (or at the page, if the passage can't be found in it).
The Library switch belongs to the chat and is remembered; a project can turn it on for all its new
chats.

Below the switch, **All folders** opens the library's folders: tick one or more, and the chat
searches only there (a folder includes its subfolders). A project can choose the folders for its new
chats on its page, next to *use the library*.

A project's documents can be set to **indexed** (the mode next to each document): they aren't sent
whole, but searched like the library in the project's chats, also with the Library switch off.

![The Library page: one indexed folder with 4 files and 5 passages, the embedding model, a search box to try, and the file list with pages, passages and the extractor used](images/library.png)

*The Library page: folders, index status, a search to try, and the files.*

![An answer that searched the library twice and answers from a quarterly report and meeting notes](images/library-answer.png)

*An answer drawing on the library. Each search shows what it looked for and how many passages it found.*

For folders too big to pin into a chat, see [Reading documents in parts](#reading-documents-in-parts).

### Limits

- Long attachments are cut and read by page, not indexed like library files.
- Library search has no reranker and no per-folder scopes in the composer; project documents can't
  be indexed for search (pin them, mention them, or put them in the library).

---

## 8. The knowledge graph

The library finds passages; the **Knowledge graph** page finds the *things* your library talks
about: the people, organizations, products, concepts, methods and terms in it, and how they relate
("hybrid search *uses* BM25", "vector search *is a* retrieval method"). Use it to get an overview of
a field, a glossary of its terms, or to let a chat follow connections across files.

![The Knowledge graph page: 273 entities, 230 relations and 980 mentions from 10 files; the file list with each file marked as in the graph; the model picker; buttons for a glossary, a taxonomy and a graph document; export links; and the entity list with types, descriptions and mention counts](images/knowledge-graph.png)

*The Knowledge graph page: files to extract from, documents to make, and the entities found.*

### Building it

1. **Pick files.** The page lists your library files; filter them and tick the ones to read, or
   **Select shown**. Each says whether it's already in the graph; **In the graph** (or the file count
   at the top of the page) shows only those.
2. **Pick a model.** A local model of about 7–15B is the default. An online model gets the text
   masked as your masking settings say, and counts toward your budgets.
3. **Extract.** A model reads each file in parts of about 6,000 characters and names what it finds.
   It runs in the background with a progress line under the button; **Stop** ends it, and the next
   run continues each file where it stopped. **remove** takes a file out of the graph with everything
   only it mentioned.

### Keeping it up to date

Extracting into an existing graph adds to it: files already read are skipped, and the same thing found
again joins the entity it already has. Above the file list, the page compares the graph with the
library and says what changed since the last run: files whose text changed, runs that didn't finish,
files no longer in the library, and new library files. **Update** takes out what's gone, reads the
changed and unfinished files again (what a changed file gave before is dropped first) and, if ticked,
the new ones. After changing the schema or the model, tick **read all again**: every file is read
from the start, one after the other, so a run you stop leaves the files it didn't reach as they
were.

Only what the text really names is kept. An entity stays only where its name occurs in the text, so
names the model makes up are dropped. Every entity and relation links to the **file, page and
sentence** it came from; the link opens the file at that sentence, highlighted. A relation whose supporting sentence the model quoted wrongly is kept at
half confidence and drawn dashed.

### Merging names

The same thing often turns up under two names ("LLM" and "Large Language Model", "KG" and
"Knowledge graph"). The page lists such pairs under **One thing under two names?**, with why they look
alike; **Merge** keeps one entity with the other name as an alias, **Keep both** remembers your
answer.

### Limiting what is extracted

A **schema** (types and predicates, one per line) limits extraction to your own vocabulary, for a
field that has one: only those types of entity and those relations are kept. Without one, a starter
set is suggested to the model and anything it finds is kept.

A type can sit under a broader one: write `researcher < person`. The model is asked for the most
specific type that fits; an entity found once as a person and once as a researcher becomes a
researcher; and picking *person* in the type filters (or in the `graph_search` tool) shows researchers
too: the filters list narrower types indented under their broader one, counted in. The taxonomy document lists the types as a tree, and the RDF exports include them. Predicates
work the same way.

### Your own ontology or vocabulary

Under **Ontology**, import a file that describes your field: an OWL ontology, a SKOS vocabulary or
other RDF (Turtle, N-Triples, TriG, N-Quads, RDF/XML or JSON-LD), or a CSV term list with a `name`
column (and optionally `kind`, `type`, `description`, `aliases` separated by `|`, and `broader`,
a term's broader term or a class's broader class).
Then press **Use in this graph**:

- Its **classes and properties** become the graph's schema, so extraction keeps to them, with their
  hierarchy (subclass of, subproperty of).
- Its **terms** (SKOS concepts, instances of its classes, the rows of a CSV) become entities the graph
  keeps even before any file mentions them, with their labels, other names and definitions; SKOS
  broader terms build the taxonomy.
- **Extraction uses your names.** When a passage names one of your terms, by its label or another
  name, the model is told the term's name and type, and what it finds joins that entity.

![The top of the Knowledge graph page: the graph bar (graph Library, used in chats, its current state, Take snapshot, New graph, the ontology and model it was built with), the Ontology section with an imported vocabulary in use and a file to import, and the Obsidian section with a vault, Read links into the graph and Propose notes](images/knowledge-graph-ontology.png)

*Which graph and state, the ontology it uses, and an Obsidian vault.*

Importing a file under a name that exists makes a new **version** of it. A graph uses one version;
**Use no ontology** takes away what the last one brought in that no file mentions. RDF files need the
**RDF parsers** extension (Settings → Services, on by default); a JSON-LD file must carry its
`@context` itself, since nothing is fetched from the web.

### Several graphs, and snapshots

The bar at the top of the page says which **graph** you're looking at. **New graph** starts another
one, for example for a deal room or one field, with its own files, ontology and extraction model;
the first one, *Library*, is the graph from before. **Use in chats** picks the graph that chats with
the Library on use.

**Take snapshot** freezes a graph as it is now, with the ontology version and model it was built with.
Pick it under **State** to browse it, make documents from it or export it; a snapshot can't be
changed. Documents and exports say which graph, snapshot and ontology version they came from.

### Obsidian vaults

A library folder with an `.obsidian` folder in it is an Obsidian vault, and the page shows an
**Obsidian** section for it:

- **Read links into the graph** turns the vault's notes into entities, without a model: a note's
  `type`, `aliases` and `description` from its front matter, its `[[links]]` as *links to* relations,
  its tags as *tagged*, and typed links (`uses:: [[BM25]]` or a front-matter property holding a link)
  as relations named after the property. **Update** reads changed notes again the same way.
- **Propose notes** writes notes for entities that have none, into a folder of the vault you name
  (`myllama` by default): front matter with the type and other names, the description, the relations
  as `[[links]]` and where each was found. Nothing is written until you tick it; **show diff** shows
  what a note would say, or what would change. myllama only ever updates notes it wrote itself (they
  carry `myllama: knowledge-graph` in their front matter), and only when you haven't changed them
  since.

### What you can make from it

- A **glossary**: every term with its type, other names, a definition and links to the file and page
  it came from.
- A **taxonomy**: what is a kind of what, and what is part of what, as a nested list with sources.
- A **graph** in the canvas, for all types or one, or around one entity (**Graph around it** in the
  entity list).
- **Exports** for other tools: Turtle (SKOS), JSON-LD, CSV and GraphML.

Glossary, taxonomy and graph are canvas documents: a snapshot of the graph when you made them, which
you can edit, export or save to a project like any document. Making one again after a new extraction
gives a new document.

![A graph document in the canvas: 65 entities and 55 relations drawn as coloured dots by type (technology, concept, file, method, product and more), with labelled arrows such as uses and part of between them, type chips to filter, a Find box and a Fit button](images/graph-view.png)

*A graph in the canvas. Click an entity for where it was found and to add its relations.*

In the graph view, the chips at the top switch types on and off, **Find** highlights entities by
name, and **Fit** shows everything. Click an entity to see its description, other names and where it
was found (each place opens the file at its page), and **Show its relations** to add its neighbours.

### The graph in your chats

With **Library** on, the graph takes part in every chat, whatever the model:

- **What your message names comes with what the graph knows.** The things your message names, by
  name or other name, are looked up in the graph. What it knows about them goes along as a short
  **Knowledge graph** part of the context: type, other names, description, main relations and where
  each was found. The places are numbered sources like library passages, so the answer cites them
  as chips that open the file at the quote; the answer's sources say "knowledge graph", and its
  details list the entities. It shows in the context meter, and online models get it masked like
  the rest.
- **Library searches use the graph's other names.** A search for "RRF" also finds passages that only
  say "Reciprocal Rank Fusion", and the other way round.
- **Models that call tools can ask the graph themselves:** `graph_search` finds entities by name or
  description, `graph_neighbors` lists what one is connected to. Both cite the file and page, like
  library passages, so the answer's citations work the same way.

**Names in answers.** Whatever the Library switch says, a name the graph knows is underlined with
dots where an answer first uses it. Hovering shows what the graph says about it: its type, its
description, its closest relations and where it was found (a file and page, or a chat). A click
opens the graph around it as a canvas document beside the chat.

**What chats add to the graph.** A project chat uses its project's graph (its research basis);
other chats use the graph marked **Used in chats**. Three things go into it:
- **What you confirm.** When you accept a suggested memory (see Memory), its people, places and
  things go into the graph, and so do its relations ("Lena *visits* Zurich"). The chat is cited as
  where they were found. Nothing from a chat goes in unconfirmed, and a chat isn't read a second
  time for the graph.
- **Attached documents.** A document attached to a message is read for entities and relations like
  a library file. It is cited by its name and opens the chat.
- **Canvas documents.** A document an answer writes (prose or a table) is read the same way, and
  again when a later answer changes it.

Documents are only read into a graph that already has something in it, and wait while another
extraction runs.

### The wiki

Each graph keeps a **wiki**: a page for each important thing in it, written by a local model from
the places the graph found it. A thing found in at least two sources (library files, chats,
attachments, canvas documents) gets a page, up to 25 per graph. **Make a wiki page** on an entity in
the list gives any other one a page too, and **Remove from the wiki** takes one out (its versions
are kept, so adding it again brings it back).

The wiki is the **Wiki** section of the Knowledge graph page, and a project's **Wiki** view shows the
wiki of the project's graph. Pick a page on the left to read it. Every sentence ends with footnotes
to where it was found; a footnote shows the quote and opens the file at its page, the chat or the
document. "3 new" next to a page says how many places it hasn't read yet.

Pages keep themselves up to date. After an extraction adds something (a library update, an attached
or canvas document, a memory you accept), the pages of the things it mentions are updated in the
background with the graph's model; **Update the pages** does it now. An update only **adds**
paragraphs, each with its sources; it never rewrites what a page says. So you can edit a page freely
(**Edit** opens it in the canvas, with its versions and a diff of what each update added), and
your text stays through every update. Text you put under a heading of your own stays there; new
paragraphs go under the heading the model picks, or a new one.

### Limits

- From chats it takes only what you confirm, and attached and canvas documents; it doesn't read the
  conversation itself. Taking back a memory (Undo) doesn't take it out of the graph.
- Names are marked by their exact name or another name the graph knows; a different spelling or an
  inflected form isn't.
- An ontology's datatype properties aren't used, and there is no reasoning beyond the hierarchy (no
  domain and range checks, equivalent classes or restrictions). A class with several broader classes
  keeps one.
- The wiki only adds: a page doesn't notice when a source changes its mind, and repeats itself if
  the model misses that the page already says something. A small model writes short, plain
  paragraphs. Pages aren't sent to chats; the graph part and the library are.
- Merges are suggested from names; two names that mean the same but look different aren't found.
- The taxonomy is only as good as the text: documents that rarely say "X is a kind of Y" give a flat
  one. Ten documents took about 20 minutes with a 27B local model.

---

## 9. Deep research

**Research** in the composer is for questions that need more than one search. When the question is
vague ("Research electric cars."), it first asks two to four questions: which region, which years, how
deep, what the report is for. Each comes with the answer it would go with, filled in; change what you
like and press **Start research**, or **Skip the questions**. Then the model plans a few
sub-questions, researches them in parallel, takes notes from the pages it reads, and writes a report
with numbered citations. With **Library** on, each sub-question is also looked up in your library,
and the report cites your files next to web pages; without web search set up, it researches your
library alone. The report opens in the canvas; the chat gets a short direct answer. A card
shows each step, the cost so far, and **Stop**.

A research run is a background job: it keeps going if you close the tab, saves its progress after
every step, and can be resumed after a stop, a budget limit or a restart without redoing finished
work. You can have it pause after planning so you can edit the sub-questions first, and steer it
while it runs. Budgets limit time, sources and cost.

![A deep research answer: a card saying 3 sub-questions and 41 sources were researched in 58 seconds, a short direct answer in the chat, and the full report open in the canvas](images/research.png)

*Deep research: the run's card and short answer in the chat, the report in the canvas.*

### Starting from the knowledge graph

With **Library** on and a [knowledge graph](#8-the-knowledge-graph) built, a run starts from what the
graph already knows. The planner gets a part of the graph (entities, how they relate, and where each
was found) and builds sub-questions around its entities, looking for what the graph doesn't say. Each
researcher gets the graph's lines about the things its sub-question names, to check against what it
reads. The report has the graph part as its first section and cites the files and pages it came from
like library passages. The card says which graph it started from and how much of it.

Which part depends on what the research is for:

- **Outside a project:** the entities the question names in the graph chats use, with one step around
  them.
- **In a project:** the project's **research basis**, on its page: the graph and its state (current
  or a snapshot), the entity types (a type includes the narrower ones under it), the relations, the
  library files or folders the entities must be found in, how many steps around the named entities,
  and how many entities at most. When the question names none of them, the most mentioned entities
  that fit are used. Type a question under **Preview** to see what it would start from. The setting is
  kept in the project's `knowledge-graph.yaml`.
- **For one run:** next to **Research**, pick another graph, or **No graph**.

A resumed run keeps the part it started with.

### Research questions as a tree

For research that is more than one question, a project's **Research** tab (next to **Settings**)
holds a tree of questions:

- **Add** the question the project is about, then **Suggest**: the model proposes sub-questions that
  together answer it. They show as suggestions; **Accept** or **Dismiss** each, or add your own.
  After a question is answered, **Suggest** proposes follow-ups from what it found.
- **Run** researches a question in its own chat in the project, with its parent questions and your
  notes, starting from the project's research basis. If it asks clarifying questions, answer them in
  the chat or **Skip questions** in the tab. The tab shows each run's progress, its short answer, and
  the graph entities the question and answer name; **Chat** and **Report** open them.
- **Run branch** researches every question under one (and itself) that has no finished run, without
  clarifying questions. Two research runs go at a time; the others show as waiting and start when
  one ends.
- An answered question lists its **claims**: each sentence of its report that cites a source, with
  that source (click it to open the file at the passage, or the web page) and the graph entities it
  names. **Entities in the findings**, above the tree, lists every entity the claims name; pick one
  to see everything the research found about it, question by question.
- Each question can have notes (sent with the run), its own model, and limits: minutes, cost and
  how many sub-questions. Edit a question by clicking it; move it up, down, under the one above or
  out a level.
- **Write report** turns the answered questions into one report in a project document: their
  findings merged under the questions, with one numbered source list, and the questions still open.
  Writing it again adds a version.

### Limits

- Research runs on the chat's model and doesn't check every claim by itself (use **Check
  citations**).
- It asks clarifying questions only before a run starts.

---

## 10. Checking an answer

### Citations

Each `[n]` in an answer becomes a chip: hover for the source, click to pin it. myllama checks the
numbers on its own: markers that point at no source are flagged, and the panel under the answer says
how many sources are cited and how many unused.

**Check citations** goes further: it reads each cited page and asks a model whether the page supports
each sentence citing it (supported, partly, not supported, couldn't verify), with the page's own
words as evidence. If the quoted evidence isn't actually in the page, the verdict is downgraded, so
the checker can't vouch with invented quotes. Chips are coloured by the result.

### How an answer was made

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

---

# Organizing and remembering

## 11. Projects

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
  - the project's **memory**, and what its summaries must keep (Context);
  - its **research basis**: the part of a knowledge graph its deep research starts from (see
    [Starting from the knowledge graph](#starting-from-the-knowledge-graph));
  - deleting the project (its folder goes to a trash folder; its chats stay).

![Project settings: model and effort for new chats, the library and masking defaults, the AGENTS.md instructions in the editor, and two prompt modules, one limited to ollama models](images/project-settings.png)

*Project settings: defaults for new chats and the project's instructions, with modules you can switch and reorder.*

Instructions may use `{{date}}`, `{{project.name}}` and `{{user.name}}`. HTML comments in them are
notes for you and aren't sent. Each part shows how many tokens it costs per message.

**Project documents** are text files in the project's `docs/` folder, each with a mode:
**pinned** (sent with every message), **manual** (sent when a message mentions it, `@name`) or
**off**. The page warns when pinned documents take a large share of the model's window. For many or
large documents, send them [in parts](#reading-documents-in-parts) instead.

### Reading other projects

A project can **read** other projects (Settings → Assistant and other projects → Reads). Its chats
then also see their memory (both `memory.md` and long-term memory) and their knowledge graphs,
read-only: nothing is copied, and a chat can't change or forget what belongs to a project it only
reads. Reading goes down a hierarchy: a "Me" project that reads "Work" also sees what "Work" reads.

### Personal assistants

An assistant is a project whose chats answer only from your own facts: the project's knowledge graph
with what its sources say, its memory, the projects it reads, and the calendars open to it. Assistants
have their own section in the sidebar, above Projects; its **+** makes a new one. You can have
several, say a "Me" that reads your work and family projects, and a "Health" one that reads only
its own notes. Any project can also be switched to an assistant, and back, in its settings
(Assistant and other projects).

- **Cited, or declined.** Each statement cites its source, like `[2]`, or `(memory)`. A question
  your facts don't answer gets "I can't answer that from your facts" and what's missing, not a
  guess.
- **A report under each answer.** One line says how many statements your facts back and whether
  anything left this Mac. Open it for the things and sources the answer used, the statements nothing
  backs, statements that cite only the web, and where the answer was made.
- **Local models only**, unless you tick **Online models may answer**. Then names and identifiers are
  always masked, and facts kept on this Mac (a calendar, by default) are left out; the model is told
  they exist, and the report names them.

An assistant's page says that it answers only from your facts and how many projects it reads.

### Calendars

Settings → **Calendar** adds a calendar from an `.ics` file or a published calendar address (Apple
Calendar, Google and Outlook can publish one). Tick the projects whose chats may see it (or every
chat). In those chats, the events a question is about come with it as facts to cite: the days it
names ("tomorrow", "on Friday", "next week", "4 December"), else the next two weeks, plus events its
words match ("the dentist"), a recurring one once. Only attendees' names are kept, not their
addresses. By default a calendar's events never go to an online model; its switch allows them
(masked). Addresses are read again every 30 minutes, files when they change.

### Projects from templates

A **template** is a research strategy for a project. The **Templates** page (in the sidebar) lists
them. The first one, **Due diligence on a deal room**, asks for a project name, the company it is
about, the deal-room folder and a model. **Create the project and start** makes the project, adds
the folder to the library if it isn't there, and runs the template's steps. The project's
**Template** view (next to **Research** and **Settings**) shows each step:

1. **Index** the deal-room folder.
2. **Sort the documents** into contracts, financial, corporate, HR, IP and other, with a one-line
   summary of each.
3. **Extract** parties, contracts, clauses, obligations, amounts and dates into the project's own
   knowledge graph, with the template's vocabulary, and make it the project's research basis.
4. **Check the risks**: change of control, early termination, exclusivity, liability caps, IP
   ownership, key people, litigation, insolvency or sanctions. Each point gets a status (**risk**,
   **fine**, **unclear**, **not found**) and a finding citing the files, with links that open them
   at the passage.
5. **Add questions** to the project's [Research tab](#research-questions-as-a-tree), for you to run.
6. **Write the report**: a summary, the checklist, the open points, the documents by type, and the
   parties and obligations the graph found, with one numbered source list. Writing it again adds a
   version.

Each point of the checklist is answered by the cheapest way that gives a **good enough** answer: a
decisive status, at least one source, every citation backed by a quote that is really in that
source, and at least medium confidence. If the deal-room files don't give one, the point goes on to
a **web search** and then a **deep research** run in the project, but only as far as the template
allows for that point: contract terms stay in the deal room, while litigation and insolvency may be
looked up on the web. **why** under a point shows each attempt and what was missing. A point that no
allowed way settles keeps its most decisive answer, marked **not settled**, and is listed as open
in the report. **Check again** answers one point anew; **From here** runs a step and the ones after
it.

The project keeps its own copy of the template, `template.yaml` (and its vocabulary) in the
project's folder: edit it to add points, allow the web for one, or change what counts as good
enough. Your own templates go in `~/.myllama/templates/<name>/template.yaml`.

### Limits

- The assistant's check reads citations, not meaning: a statement that cites a fact counts as
  backed even if the fact doesn't say quite that. Check the sources it lists.
- The graph part comes from the things a question names or its words find; a fact the graph or its
  quotes don't hold isn't seen, even if a library file has it.
- Calendars are read, never written; time zones are read as times on this Mac, and only daily,
  weekly, monthly and yearly repeats are expanded. Questions about dates are understood in English.
- Episodes ("last time in this project") come only from the project itself, not the ones it reads.

---

## 12. Finding and marking things

### Search

The magnifier at the top of the sidebar (or ⌘⇧F) searches every message and chat title. Type a few
words: every one must occur, and the last may be the start of a word ("sourdough sched"). Results
are chats, best match first, each with up to three matching messages and the words highlighted.
Opening a message takes you to it in its chat, on the right version. Your highlights and notes are
searched too (shown as **Note**), and so are chat tags.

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

![The Notes page: tag chips for change-of-control, deal-room, due-diligence and todo, and the highlight with its note listed under #change-of-control and under #todo](images/notes.png)

### Limits

- Search finds words, not meaning.

---

## 13. What the model sees and remembers

### The order

Every request is built in the same order, stable parts first:

1. your global instructions (`~/.myllama/AGENTS.md`, Settings → Prompt);
2. the project's instructions, its enabled modules and its pinned documents;
3. the skills index, then your memory (and the project's);
4. the chat's system prompt;
5. a summary of compacted history, if any;
6. sources (library passages, then web results), what the knowledge graph knows about what the
   message names, recalled memory, then the history;
7. your message, with open canvas documents and the documents it mentions in front of it (so they
   always show their current text and don't pile up in the history).

Keeping the stable parts first lets providers reuse their cache from one message to the next, which
makes answers faster and cheaper.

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

**Long-term memory** holds the details that matter only sometimes: a decision, who works on what, a
contract's end date or a budget. Models that call tools keep them with `memorize`, connect things
with `relate` ("works on", "depends on"), and keep dated values with `set_attr`; a new value closes
the old one, which stays in the history. These aren't sent with every message. When a message touches
them, the matching ones are added as **Recalled memory**, within a small budget, and the model can
look further with `recall`. The **Memory graph** page lists what is kept (things, relations, facts),
each with when and where it came from, and **Forget** archives one.

**Suggested memories.** You don't have to ask. After each answer a local model reads the turn and
suggests what's worth keeping: a fact you mentioned in passing ("I moved to Basel two weeks ago"), a
preference, a decision, a date or an amount. Each suggestion says whether you said it or the model
inferred it, quotes your words, and is dated by when it became true ("since 2026-11-17"), so later
chats can tell what is current. The answer shows "2 suggested" in its action row; open it to
**Accept**, correct the wording first (pencil), or turn a suggestion down. The same list waits at the
top of the Memory graph page, with **Accept all**.

A suggestion can also be set against what memory already holds:
- **replaces:** things changed (you moved, a deadline moved). Accepting it retires the old memory,
  which stays in the history.
- **contradicts:** the two disagree and it isn't clear which is right. You choose: **Use the new
  one**, **Keep both** (linked as contradicting), or **Keep the old one**.

This covers memory.md too. When you mention that you've moved, a memory.md line saying where you
lived shows up as **replaces** (accepting it rewrites the line) or as **No longer true** (accepting
it takes the line out). Agent-memory facts that are out of date are suggested for retirement the
same way, even when the model already saved the new fact while answering. One update can replace
several old memories at once. A line of memory.md is never changed or taken out without your OK.

Kept suggestions can be taken back with **Undo**, which also puts memory.md lines back. Settings → General → Memory has the switches:
**Suggest memories** (on by default), **Confirm suggestions** (*all* wait for you by default;
*inferred* keeps what you said yourself at once; *none* keeps everything at once) and the **model**
(by default the chat's model when it's local, else a small local one; suggestions never use an online
model). Contradictions always wait for you.

**What happened last time.** Memory also keeps **episodes**: a few sentences on what a chat was
about, what was found or decided, and what was left open, linked to the chat. A chat gets one when
it has gone quiet for three hours, and when it is compacted; if you continue it later, the new part
gets its own. Chats of a single question are skipped, and so are chats that have been quiet for more
than a week. A new chat in a project starts with **Last time in this project** in its Recalled memory:
the episode of the project's most recent other chat, so it knows what was decided without being
told. Episodes of other chats are found like any memory ("what did we say about Porto?").

After a project's chat gets its episode, memory also **reflects** on the project's new episodes and
suggests **decisions** and **lessons** (what worked, what didn't). They wait in the inbox like other
suggestions, marked "drawn from your chats", with the episode they rest on; a kept one is linked to
it. Episodes and reflection use the same local model and the same switches as suggestions; an
episode is never suggested for replacing or retiring, since it records what happened.

**Fading, forgetting and export.** A fact that goes unused fades: it counts for its importance,
halved every 30 days since it was last used, and each use (in Recalled memory, or found with
`query_memory`) doubles that time. Once a day, facts that have faded far enough (about two and a
half months unused for a fact of middling importance) are **archived**: no longer recalled, but
listed under **Archived** on the Memory graph page with **Restore**. Profile facts and preferences
never fade. Forgetting a memory (× on the page, or the model's `forget`) archives it too, with the
lessons and decisions that rest only on it.

**Deleting a chat** removes for good what only that chat supported: facts, relations and values
said only there, its episode, its suggestions, and its facts in the knowledge graph (things only it
mentioned go too). What another chat also said stays, and so do messages a branch of the chat still
shows. A fact the deleted chat had replaced becomes current again. memory.md isn't touched: you edit
it yourself.

**Export** (bottom of the Memory graph page): **JSON** is everything, archived facts included, with
the chat each came from; **JSON-LD** is what is current, as linked data (schema.org and PROV terms)
for other tools.

Memory is sent to online models like the rest of the chat, masked if the chat masks names.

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
automatically before a message would pass 80% of the window, or when you ask (`/compact`). Nothing is
deleted: a "Compacted here" divider shows the summary, and editing or retrying older messages still
works.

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

### Limits

- Memory is only what you or the model saved; it doesn't draw on past chats by itself. In a first
  evaluation, models saved in too few chats, so long-term memory recalled far less than the same
  history in context would give ([research/memeval.md](research/memeval.md)); saving by the system
  comes next.
- The context drawer can't leave a part out for one turn, and switching models doesn't preview
  another tokenizer.
- Answers from before M6 show their context as one "history" area.

---

# Letting models act

## 14. Tools, skills and rules

### Tools and approvals

Models that can call tools may use web search, the library, the knowledge graph, a calculator,
`read_attachment`, memory, skills and the tools of your MCP servers and APIs. For each tool you
choose in the Tools menu whether its calls **run**, **ask first** (Allow / Deny appears in the answer)
or are **off**. Every call shows in the answer and can be expanded to see what the model got back. An
answer stops calling tools after eight rounds.

### Skills

A skill is a folder with instructions for a kind of task (the format Claude Code uses). Only a
one-line index of your skills goes with each message; when a request matches, the model loads the
skill, and the files it refers to, as it needs them. You can also start a message with
`/skill name`, or name it anywhere with `@name` (typing `@` lists your skills). The **Skills** page
lists them with how often they're used; you can write new ones in the editor or import yours from
Claude Code. myllama keeps its own skills, apart from those you use for coding.

A project's page lists the skills too, with a switch each: a skill turned off there is off in that
project's chats only, and one turned on there works there even when it's off on the Skills page.

Some skills come with scripts (a Python file that fills a form, say). In agent mode the model can run
them in the chat's folder, after you allow each run, in a sandbox on your Mac: no internet, it can
write only in that folder, and it can't read where keys and sign-ins are kept (`~/.ssh`, the
Keychains, browser data, myllama's data folder) or start other apps. A skill's rules that run
commands run in the same sandbox.

### MCP servers

MCP servers add tools: a file system, your notes, an issue tracker. Set them up in Settings → MCP
(paste your Claude Desktop configuration, or edit `mcp.yaml`). Each server shows its status, tools
and log; switch it on for a chat in the Tools menu. Their tools ask first by default.

A server that runs on your Mac (a command) runs as you, with your files. `sandbox: true` in its
`mcp.yaml` entry runs it in the sandbox skill scripts use: it can't read your keys, writes only in
its folder, the temporary folders and package caches, and has no internet
(`sandbox: {network: true}` gives it the internet). Settings → MCP says so next to the server. It is
off by default, because many servers are there to work on your files.

A server can also offer **resources** (documents, records) and **prompts** (ready-made requests).
Type `@` in the message box to attach a resource: it is read and sent like an attached file. Type `/`
to start from a server's prompt: it asks for what the prompt needs, then puts its text in the box
for you to edit.

Servers on the web that need an account show **Sign in** in Settings → MCP: it opens the service's
own sign-in page in your browser, which sends you back to myllama. The sign-in is kept in the
Keychain; **Sign out** forgets it.

While one of its tools runs, a server may ask for a model answer (sampling). The chat shows the
request with **Allow**, **Allow for this chat** and **Deny**; your chat's model answers, masked like
the chat.

### APIs

Any web service with an OpenAPI description can become tools. In Settings → APIs you give it a name,
the address of its description, and its key (kept in the Keychain), then tick the operations a model
may use: "list notes", "add a note". Switch the API on in the Tools menu like an MCP server. Reading
runs by itself; anything that changes data asks you first.

A call to your Mac or your local network (`localhost`, a NAS, a router, a `.local` name) asks first
too, reads included: the answer shows **Always for this API** next to Allow, and Settings → APIs
shows the APIs allowed so, with a box to take it back. A key goes only to the address it was saved
for: a service that redirects somewhere else isn't followed.

**Learning an API.** With web search on, a model can integrate a service it has no tools for. Ask for
something the service does ("Use Open-Meteo to get tomorrow's high in Lyon"), and the model reads the
service's API documentation, writes down the calls it needs, and tries them in the answer:

- Calls that only read run by themselves; a call that changes something waits for **Allow**, and so
  does any call to your Mac or your local network.
- A saved key stays with its address: a new draft that points the same name somewhere else is
  refused, and the model has to use a new name, which asks for its own key.
- If the service needs a key, the answer shows a key field (with a link to where keys are made). What
  you paste goes to the Keychain; the model never sees it.
- What worked is saved as a profile and waits in the memory inbox (Memory graph → Suggested). Once you
  accept it, any chat whose message names the service gets those calls as tools, without reading the
  docs again, also with web search off.
- If a saved call starts failing as if the service changed (the address is gone), the model is told
  so and, with web search on, learns that part again; the new version waits in the inbox, and the old
  one stays in `~/.myllama/apis/history/`.

Learned APIs show in Settings → APIs with their version, where they stand and the docs they came from,
and can be switched off or removed there like the others.

### Rules

Rules are what myllama enforces whatever the model says. Write them in Settings → Rules (or in a
project's or a skill's `rules.yaml`): never fetch an internal host, ask before any call that writes
to an API, black out card numbers in tool results, don't send a message that contains a password,
add "check the numbers" under answers that have numbers, or run your own script to decide. A rule
that fires shows in the answer, so you always see why a call was blocked or a result changed.
`sandbox: true` on a rule runs its script in the sandbox (no internet unless
`sandbox: {network: true}`); a skill's scripts always run there.

![An answer that listed and added notes through an API; deleting a note was blocked, shown by a row reading Rule “Notes are never deleted” · Blocked api__notes__deleteNote](images/rule-blocked.png)

*A rule stopped the model from deleting a note; it said so and went on.*

### Limits

- Skill scripts run only in agent mode (and on macOS, in its sandbox).
- MCP sampling answers only while one of that server's tools runs in a chat.
- A model learns an API only with web search on, and reads its docs only on public sites. A learned
  API runs plain HTTP calls with JSON: no sign-in flows (OAuth), file uploads or paging. A new version
  keeps only the calls tried in that version.

---

## 15. Agents

**Agent** in the header lets a model work in a folder you choose: read files, edit them, run
commands. The folder's own `CLAUDE.md` or `AGENTS.md` applies, and the composer shows where it is
working.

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

### Bigger jobs

A model can hand a step to a helper with its own context, or the same task to one helper per file
("summarize each of these 50 contracts"); only the results come back. Start a message with `/goal`
("/goal --minutes 10 make the tests pass") and the model keeps working with its tools until the goal
is reached or its budget runs out, then says which.

**Workflows** are fixed recipes in a YAML file: list the files, summarize each, write a report. Type
`/workflow` to pick one; it runs the same steps every time, each shown in the answer.

### Guardrails

Guardrails keep every agent inside its folder, whatever the model says: reading or writing
elsewhere, `ls ~/Documents`, `cd ..`, `sudo` or piping a download into a shell are stopped, and the
answer shows why. You can add folders, forbid or allow commands, limit which websites are used, and
cap what one answer may spend in tokens, minutes or dollars (Settings → General → Guardrails).

Guardrails check every command in a line (`npm test; sudo …` is stopped too) and paths written with
`..` or `$HOME`. The shell can still say a thing in ways no check foresees, so they are the second
line: the first is that a command asks you before it runs.

### Limits

- Agent mode for Codex and Vibe can't ask before each command.
- Edits show per tool call; there is no diff of the whole folder.

---

# Staying in control

## 16. Privacy and masking

Local models always get the real text. Online models see what you send them, so the **Mask** menu
in a chat's header has two switches that replace sensitive values with placeholders before anything
leaves your machine, and put the real values back in the answer:

- **Names:** the people, organizations and places in your list (Settings → Privacy), each with the
  other forms it's written in. "Anna Schmidt" and "Frau Schmidt" both become `[PERSON_1]`, the same
  placeholder every time.
- **Identifiers:** email addresses, phone numbers, IBANs and card numbers (checked by their
  checksums), street addresses (German, English and French forms, with postcode and town when they
  follow), birth dates (only next to "born", "geb.", "Geburtsdatum", "né le" and the like, so other
  dates stay), optionally IP addresses, and your own patterns (e.g. a customer number). The same
  value always gets the same placeholder, however it's written: "3 May 1985" and "03.05.1985" are
  one `[BIRTHDATE_1]`.

![The Mask menu in a chat's header with the Names switch (2 names from your list) and the Identifiers switch (email addresses, phone numbers, IBANs, card numbers) both on](images/mask-menu.png)

*The Mask menu: a switch for names and one for identifiers.*

The switches can be set per chat and as defaults per project. Masking covers everything sent for that
chat: messages, history, instructions, memory, attachments, documents, library passages, tool
results, summaries, deep research and citation checks. Tools on your machine get the real values; web
searches and MCP servers get placeholders. **View context** shows exactly what is sent.

**Images** (a photo or scan of a letter, a screenshot) are read on your Mac with its built-in text
recognition. The words that would be masked in text (names on your list, names found, identifiers)
are painted black, and the model gets that copy. An image that can't be read (the Python worker isn't
running, or this isn't a Mac) stays on your machine, and the model is told an image was held back.

**Agent mode:** in a chat that masks, Claude Code and Vibe work in the folder through myllama's file
tools (list, read, search, write, edit, run a command), so what they read is masked; their own file
tools, and Claude Code's project instructions file, are turned off for that chat. Codex's own tools
can't be turned off: what Codex reads goes to OpenAI as it is, and the Mask menu says so. Models that
call tools always use myllama's file tools.

![View context for a masked chat: the user's message is sent as 'Draft a short email to [PERSON_1] at [ORG_1] ([EMAIL_1], [PHONE_1])' and the earlier answer also uses [PERSON_1]](images/view-context.png)

*View context shows what actually goes to the model. The chat shows the real names; the model sees placeholders.*

### Names that aren't on your list

Before anything goes to an online model, the new text is searched for people and organizations on
your computer, by a local model or, if you install it, GLiNER (a small model made for finding names).
Each name found gets its own placeholder, kept in every chat, and the chat tells you above the
composer what it masked. **Add to list** moves a name to your list, with the same placeholder;
**Don't mask** sends it as written from then on (for a public company, say). Settings → Privacy lists
every name found and sets how they're found, or turns it off. Detection can miss a name, so the list
is still what's sure to be masked.

![A chat with names masked: above the composer, a green notice says a name that isn't on the list was found and masked, Kathrin Lenz → [PERSON_4], with Add to list and Don't mask](images/names-found.png)

*A name found in the message and masked; the model saw [PERSON_4].*

A local model can also **suggest names for your list** from a chat, a pasted text or a document;
you choose which to add. That text never goes online.

![Settings, Privacy tab: the identifier patterns with examples, a box for your own patterns and for trying a text, and the names list with other forms, kind and placeholder](images/settings-privacy.png)

*Settings → Privacy: patterns, your own patterns, a box to try a text, and the names list.*

**API keys** are stored in the macOS Keychain; the files only hold a reference, and keys never reach
the browser.

### Limits

- Masking catches listed names (also with a genitive s: "Annas" → `[PERSON_1]s`) and the names
  detection finds, which can miss some; other forms need adding as aliases.
- It doesn't cover street addresses or birth dates, images, or files an agent reads itself.
- **View context** shows names found in earlier sends, not yet those in the draft.

---

## 17. Usage, cost and budgets

Every model call is recorded on your machine: answers, and the calls you don't see (research steps,
compaction, citation checks, knowledge-graph extraction, templates, memory suggestions, titles). Each record has the tokens the provider
reported, the price at the time, the speed, and how full the context was.

- **Per answer:** the stats line and its details ([How an answer was made](#how-an-answer-was-made)).
- **Per chat:** the context meter's **Stats**: totals for the path you see and the whole chat
  (retries count too), cache hit rate, and a chart of how the context grew.
- **The Stats page:** tokens or cost per day by provider or model; tables by provider, model, chat
  and project; local model speed by context size; filters and CSV/JSON export.
- **Prices:** Claude API prices are built in; others can be set per model. Subscription and local
  answers have no per-token cost.
- **Budgets:** daily or monthly limits for all API use, one provider or one project. The composer
  warns before a message that would go over one. Work outside a chat's answer stops at a used-up
  budget: deep research, graph extraction, project templates, the research tree, ⌘K rewrites and
  claim checks.

![The Stats page: total tokens, API cost, calls and cache hit rate; a chart of tokens per day by provider; tables by provider and by model](images/stats.png)

*The Stats page.*

### Limits

- Costs haven't been compared with the providers' dashboards, and Claude Code's usage limits aren't
  shown.

---

## 18. Settings and your files

Everything is in `~/.myllama/`:

| Path | What |
|---|---|
| `data/myllama.db` | chats, documents, usage, the library index, the knowledge graph, memory, research jobs, stars |
| `data/files/` | attachments (stored once by content) and their extracted text |
| `AGENTS.md` | your global instructions |
| `memory.md` | what every chat knows about you (projects have their own) |
| `projects/<name>/` | a project: `project.yaml`, `AGENTS.md`, `prompts/`, `docs/`, `skills/` |
| `skills/` | your skills |
| `config.yaml`, `providers.yaml`, `models.yaml` | general settings, providers, per-model overrides |
| `mcp.yaml`, `pseudonyms.yaml` | MCP servers; names and patterns to mask |
| `rules.yaml`, `apis.yaml` | rules around every chat turn; APIs that become tools |
| `workflows/` | workflows (`/workflow name`) |

**Settings** lists its tabs down the left in four groups: Chats (General, Prompt, Memory, Voice,
Privacy), Providers and models (Providers, Models, Ollama), Tools (Search, MCP, APIs, Calendar,
Other apps, Rules) and System (Services, Files). In a narrow window they are in a menu above the
page. Each tab edits these same files, keeping your comments; you can also edit them by hand and the app picks the change up at once. A file with a
mistake isn't applied: the last good version stays in use and Settings shows the error. The
[reference](reference.md) lists every key of these files and the environment variables.

### Other apps

**Settings → Other apps** lets an editor or a script use myllama's models through an
OpenAI-compatible API (`http://localhost:7331/v1`): add the app, copy its key (shown once) and give
the app that address and key. Its requests get its project's prompt and masking, and what it used
shows there.

### Services and extensions

**Settings → Services** shows the programs myllama works with (the Python worker, MCP servers,
whisper.cpp, Ollama, the Claude, Codex and Vibe apps) and whether each is running, with a Restart
button for the ones myllama starts. Below them are the features myllama is made of and its
extensions (memory, long-term memory, the knowledge graph, voice, highlights and notes, starred
answers, deep research, API tools). An optional one can be turned off there: it stops at once, and
its buttons and pages go when you reload the page; turning it on again may need a restart of
myllama, which the row says.

**Sign other browsers out**, also under Services, makes every other browser sign in again.

---

# Background

## 19. How it's built

```
 browser (the window)                your machine                          outside
┌──────────────────┐   HTTP + SSE   ┌──────────────────────────┐
│ React app        │ ─────────────▶ │ myllama server (Node)    │ ──▶ Ollama (local models)
│ chat, canvas,    │ ◀───────────── │  context assembly, meter │ ──▶ Claude Code / Codex / Vibe
│ settings, stats  │   live updates │  privacy masking         │       (your plans, local programs)
└──────────────────┘                │  tools, MCP, skills      │ ──▶ Anthropic / OpenAI / Mistral APIs
                                    │  library index, research │ ──▶ web search provider
                                    │  memory, knowledge graph │
                                    │  SQLite in ~/.myllama    │
                                    └────────────┬─────────────┘
                                                 │
                                    Python worker: PDF tables, Office, OCR,
                                    names, voices, blacking out images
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
- **Memory and the graph learn from your chats, with your say.** What a local model suggests from a
  chat waits in an inbox until you keep it; a kept fact goes into memory and, as a cited source,
  into the knowledge graph. Both point back to the chat it came from, so deleting a chat takes along
  what only it supported.
- **Features as extensions.** Voice, memory, agent memory, notes, research, the knowledge graph,
  templates and the subscription providers are packages in `extensions/` that use a fixed extension API, so each can
  be turned off ([extensions.md](extensions.md)).
- **Files over forms.** Settings, prompts and skills are text files, edited in place with comments
  kept, so you can version them, share them or edit them anywhere.

---

## 20. What's planned

The milestones are in [ROAD.md](ROAD.md) §5. The v0.7 line built long-term memory (suggested facts,
episodes, fading and forgetting), the knowledge graph's ontologies, vaults, wiki and its place in
chats, the research workspace and the deal-room template. The v0.8 line started with privacy for
images, addresses and agents. Next: better library search (a reranker, folder scopes, searchable
project documents and long attachments, audio transcripts), MCP and skills completed, everyday
polish, services the model learns to call, and the personal assistant, which answers strictly from
your own facts. Image generation waits until Ollama serves image models. Last come a security
review and a check against the live provider APIs.

---

## 21. Glossary

| Term | Meaning |
|---|---|
| **Answer details** | the model, settings and usage stored with each answer; click its stats line |
| **Branch** | a new chat that shares the history up to an answer |
| **Canvas** | the document panel next to the chat |
| **Compaction** | replacing older turns with a summary to free context |
| **Context window** | how much text a model can take in one request |
| **Effort** | how much a model thinks before answering |
| **Entity** | a thing the knowledge graph found in your files: a person, organization, concept, term… |
| **Extension** | a feature packaged on its own, which can be turned off in Settings → Services |
| **Knowledge graph** | the entities in your library and the relations between them, each with its sources |
| **Library** | your indexed folders of documents |
| **MCP** | Model Context Protocol: a standard way to give models tools |
| **Masking** | replacing names and identifiers with placeholders for online models |
| **Memory** | what chats know about you: always-sent lines, and long-term memory recalled when relevant |
| **Module** | an optional piece of a project's instructions |
| **Skill** | instructions for a kind of task, loaded when needed |
| **Subscription provider** | a model used through your plan's program on this machine (Claude Code, Codex, Vibe) |
| **Taxonomy** | what is a kind or a part of what, made from the knowledge graph |
| **Version** | one of several edits of a message or retries of an answer (‹ 1/3 ›) |
