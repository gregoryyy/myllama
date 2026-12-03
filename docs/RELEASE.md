# Release notes

One entry per tagged version, newest first. Each lists what's new, where the build departed from the
plan in [ROAD.md](ROAD.md) and [DESIGN.md](DESIGN.md), and what the development cycle taught. Versions map to milestones:
v0.0.x = M1–M3, v0.1.x = M4–M6, v0.2.x = M7–M12, v0.3.x = M13, v0.4.x = M18 and M20–M24, v0.5.x =
the package structure, v0.6.x = extensions (M34) and phase 1 of ROAD.md §5, v0.7.x = phase 2, v0.8.x = phase 3,
v0.9.x = phase 4.

Releases ending in `.0` start a line of work and carry a longer overview of it: what the line is
for, how it was built, where it departed from the plan and what it taught. Patch releases list
their own changes.

---

## v0.9.0 — A security review, and what it fixed (M28)

**Timestamp** 20261204 00:30 on Day 8

Phase 4 checks what phases 1 to 3 built against the outside world: this release the code, against
the threat model in SEC.md; the next one the live provider APIs (M29). The review went area by area
(the API boundary, everything the server fetches, agent tools and approvals, rendering, masking,
uploads, dependencies) and recorded 29 findings with a severity. The high and medium ones are fixed,
each with a test; the low ones are fixed where that was cheap, and the rest are GAPS.md G30. The
findings are listed in SEC.md, "The M28 review".

**New**
- **API calls to your Mac or local network ask first:** learned and added APIs ask before calling
  `localhost`, a NAS or a router, reads included. **Always for this API** stops the asking for that
  API, and Settings → APIs can take it back. A saved key goes only to the address it was saved for.
- **Pages the chat didn't name ask first:** `web_fetch` reads pages from messages, search results and
  pages it read on its own; an address the model wrote itself waits for **Allow**, since it could carry
  the chat out.
- **Only myllama's own pages use myllama:** a page another program serves on localhost is refused,
  and so is a request the browser marks as started by another site. Request bodies are limited.
- **One-time sign-in links:** the links the server opens and prints work once; `just open` asks the
  server to open one, so the token never goes on a command line.
- **The sandbox, wider and tighter:** skill scripts and a skill's rule commands can't read keys and
  sign-ins (`~/.ssh`, Keychains, browser data, myllama's data) or start other apps, and get a minimal
  environment. `sandbox: true` runs your own rule commands and stdio MCP servers there too, off by
  default (`{network: true}` keeps the internet).
- **Rendering:** a document's print view, and HTML previews, can't run the document's scripts in
  myllama; source links are web addresses only.
- **Guardrails** check every command in a line and paths with `..` or `$HOME`.
- **Dependency audits:** `just check` runs `pnpm audit` and `uv audit` and fails on a known
  vulnerability (skipped without a network). Four were fixed by overrides and by raising the worker
  to Python 3.12.

**Deviations**
- The launch token the plan put in M28 was already built in M26; M28 added the one-time codes.
- The plan left the sandbox for MCP servers and rule commands to the review. It is optional and off by
  default, since most MCP servers are there to work on your files, but a skill's commands always use
  it: they come from whoever wrote the skill.
- `uv audit` (new in uv) replaced `pip-audit`, which would have been one more tool to install.

**Insights**
- The three high findings were all in code from the last two weeks (M46's learned APIs, M33's print
  view), and none in what SEC.md already described: a threat model has to be read again with each
  feature that adds a way out.
- Pattern checks failed in the same way three times: a command deny list matched only the start of a
  line, the preview's policy was placed by finding a `<head>` tag, and image addresses were allowed by
  their beginning. Each fix splits or anchors instead of searching.
- Cookies on localhost are shared by every port, so "a loopback origin" was not "myllama's page".

**Technical debt** (M28, left for later)
- **GAPS.md G30:** error messages passed on as they are, a calendar's secret address in a file,
  Claude Code reading a folder's own settings, agent commands with the server's environment, no
  Content-Security-Policy for the UI itself, no decompression or page limits for uploads, tool
  descriptions unmasked.
- **The `web_fetch` check is exact:** a docs page the model knows by heart asks too; reading pages
  without asking is one switch for all of them.
- **The sandbox still reads** everything it doesn't hide, and macOS services other than `open` and
  its kind are reachable.
- **Not tested end to end** in the browser: the boundary checks, the "Always for this API" button and
  the print view were tested through the server and in unit tests, not clicked.

---

## v0.8.6 — Personal assistants, projects that read each other, and a calendar (M45)

**Timestamp** 20261203 16:50 on Day 7

**New**
- **Personal assistants:** an assistant is a project whose chats answer only from your own facts:
  its knowledge graph with what the sources say, its memory, the projects it reads and the calendars
  open to it. Each statement cites its source; a question the facts don't answer gets "I can't
  answer that from your facts" and what's missing. Assistants have their own section in the sidebar,
  and there can be several.
- **A report under each answer:** how many statements your facts back, which ones nothing backs or
  only the web, the things and sources used, and whether anything left this Mac.
- **Local unless allowed:** assistants answer with local models. Allowing online models turns
  masking on, and facts kept on this Mac (a calendar, by default) are left out; the model is told
  they exist, so it says a local model can answer instead of "there is nothing".
- **Projects that read each other:** a project can read other projects' memory and knowledge graphs,
  read-only, down a hierarchy. A "Me" assistant that reads "Work" knows what Work remembers.
- **Calendar:** Settings → Calendar reads `.ics` files and published calendar addresses. The events a
  question is about (the days it names, or the events its words match) become facts to cite, in the
  projects you choose.

**Deviations**
- Strict by citation, not by ontology: an answer may combine facts, but each statement has to cite
  one; the graph's ontology steers extraction, not answers.
- The calendar uses only the extension API, but the way it adds facts (`facts` in the context hook)
  is new in the core with this release.
- An assistant is a project mode rather than its own kind of thing, so it keeps everything projects
  have (instructions, documents, research, templates).

**Insights**
- The budget was in the note but not in the graph's description of Atlas, so the first answer
  declined. Giving the assistant a quote from each place where the graph found a thing fixed it:
  details live in the sources, not the entity.
- The check first counted offers ("If you have it, tell me") and remarks on what's missing as
  statements nothing backs; the model also wrote `[memory]` and "Müller" for "Muller". Reading those
  made the report trustworthy.
- An online model that didn't get the calendar said "no calendar items are stored". Telling it what
  was kept from it turned that into "a local model can check that".

**Technical debt** (M45, left for later)
- **A check by citation, not meaning:** a statement that cites a fact counts as backed even if the
  fact doesn't say that; checking meaning needs a model reading each pair (M9's citation check could
  serve).
- **What the graph part holds:** things the message names or its words find, up to a budget, with
  one or two quotes each. A fact only a library passage holds isn't seen; the assistant doesn't search
  the library.
- **One integration:** the calendar. Mail, notes and contacts are still to come, and the calendar is
  read-only.
- **Calendar limits:** time zones are read as wall-clock times on this Mac; only simple repeats are
  expanded (no "second Tuesday of the month"); date phrases are English; published addresses are
  kept in `calendar.yaml`, not the Keychain, though they carry a secret.
- **Reads are partly read:** episodes ("last time in this project") and the wiki come only from the
  project itself; a read project's documents and rules aren't used.
- **Not measured:** checked by hand on a few questions with a local 27B model; no eval measures how
  often the assistant declines rightly or cites wrongly (fits the M38 harness).
- **Online path tested with a stand-in:** a local server registered so it counts as online; no real
  online provider answered an assistant chat.

---

## v0.8.5 — APIs the model learns once (M46)

**Timestamp** 20261203 09:05 on Day 7

**New**
- **Learning an API:** with web search on, ask for something a service does and the model reads its
  API documentation, writes down the calls it needs and tries them in the answer. Calls that only read
  run by themselves; one that changes something waits for **Allow**.
- **A key field in the chat:** when the service needs a key, the answer asks for it, with a link to
  where keys are made. The key goes to the Keychain; the model never sees it.
- **Kept for later:** what worked is saved as a small API description and waits in the memory inbox.
  Once you accept it, a chat whose message names the service gets those calls as tools, without
  reading the docs again, also with web search off.
- **When a service changes:** a saved call that fails as if the address is gone is marked out of date,
  and the model is told to learn it again; the new version waits in the inbox, the old one is kept.
- **Settings → APIs** shows learned APIs with their version, where they stand, the docs they came from
  and when each call was last tried.

**Deviations**
- A learned API is an OpenAPI description, not code: the model writes down the calls and myllama
  runs them as plain HTTP requests. That covers keys, headers, query parameters and JSON bodies, but
  not sign-in flows, paging or uploads.
- M22's cost guardrails don't apply yet: writes ask first, but a read that costs money runs like any
  other read.
- A new version keeps only the calls tried in that version.

**Insights**
- The first live run offered none of the new tools: in "the model searches" mode the composer sends
  the web tools by name and `webSearch: false`, so the check for web search has to look at both.
- Open-Meteo went from "learn it" to a saved, tested profile in one answer of a local 27B model, and
  a later chat that only named it called the saved operation directly.
- Told the API had moved, the model recalled the profile from memory and defined version 2 at once,
  without first hitting the old address.
- The memory extractor also suggested "the user saved the API" as a fact: the API row already says
  that, so it is noise to turn down.

**Technical debt** (M46, left for later)
- **No cost guardrails:** M22's budgets don't see API calls. Writes ask first, but a read that costs
  money (a paid search, a metered API) runs like any other read.
- **Plain HTTP with JSON only:** no OAuth sign-in, paging, file uploads, form bodies or binary
  answers; a service that needs one of them can't be learned.
- **Public docs only:** `web_fetch` refuses local and private addresses, so a service on this machine
  or an intranet must have its docs pasted into the message.
- **A new version forgets untried calls:** `save_api` keeps only the calls tried in that version, so
  relearning one moved endpoint can drop calls that still worked in the version before.
- **Narrow "the API changed" check:** only 404, 405, 410 and 501 mark a call stale; a renamed
  parameter that answers 400 or 422 looks like a bad argument and isn't caught.
- **Recall by exact words:** a learned API is offered when the message contains its name or title as
  words; other names for it (memory's aliases) and the recall card don't offer its tools.
- **Not tied to the answer:** an API profile's suggestion has no answer attached, so it shows in the
  inbox but not under the answer's "memories suggested" button.
- **Duplicate suggestion:** the memory extractor also suggests "the user saved the API" as a separate
  fact, which only adds noise to turn down.
- **Not covered:** only models that run myllama's tool loop were tested; Claude Code and Codex in agent
  mode weren't. No eval measures how often learning succeeds; it was checked by hand with Open-Meteo
  and a local mock service.

---

## v0.8.4 — Answers that keep running, written titles, a proposed next message, ⌘K and YAML (M33)

**Timestamp** 20261202 17:50 on Day 6

**New**
- **Answers keep running:** an answer runs on the server, so switching chats, starting a second
  answer elsewhere, reloading or closing the tab no longer ends it. The sidebar puts a dot on chats
  still being answered; opening one follows the answer where it has got to. Only **Stop** ends it.
- **Titles:** after a chat's first answer, a small local model gives it a short title (unless you
  renamed it).
- **A proposed next message:** after each answer the same model guesses what you'll write next, in
  gray in the empty composer. Tab fills it in, Enter sends it, typing replaces it. Settings → General
  → Helper model picks the model or switches either off; it is never an online model.
- **⌘K in the canvas:** select text, press ⌘K, say what to change; the chat's model rewrites the
  selection and Replace puts it in.
- **YAML mode:** config files in Settings → Files open with colors, and saving checks them first,
  naming the line of each problem ("line 5: canvas.auto: …").
- **The canvas can ask:** with "Documents in the canvas" set to *ask*, a new document is offered in
  the answer with **Open in canvas** instead of being created.
- **Pasted screenshots** become attachments, like pasted files.

**Deviations**
- ⌘K is in the canvas only, and has no preset commands or inline diff: one instruction, one
  rewrite to replace or close. ⌘K outside an editor still opens the model picker.
- The helper is a separate local model rather than the chat's model, so titles and guesses never
  leave the machine and don't cost anything on a paid chat.
- "Two answers streaming at once" became "answers that outlive the page": two chats stream at once
  because neither depends on the page; within one chat answers still queue or steer.

**Insights**
- A follower that copied the events so far and then started listening lost the events that came in
  between (the new message ids, in the live test). Copying and listening now happen in one
  synchronous step, with a queue; a test keeps it so.
- The YAML mode parsed from the start but showed no colors: the editor's highlight style named only
  Markdown tags. The browser check caught it, the unit tests couldn't.

---

## v0.8.2 — MCP resources, prompts, sampling and sign-in; skills per project; sandboxed skill scripts (M32)

**Timestamp** 20261202 15:35 on Day 6

**New**
- **MCP resources and prompts in the composer:** `@` lists the resources of your MCP servers (with
  your skills and project documents); a picked resource is read and attached like a file. `/` lists
  their prompts; one that needs arguments asks for them, then puts its text in the box.
- **Sampling:** while one of its tools runs, an MCP server can ask for a model answer. The chat shows
  the request (Allow, Allow for this chat, Deny); the chat's model answers, masked like the chat.
- **Sign-in for MCP servers on the web:** a server that needs an account shows **Sign in** in
  Settings → MCP; the service's own page signs you in and sends you back. The sign-in is kept in the
  Keychain; **Sign out** forgets it.
- **Skills per project:** a project's page switches each skill on or off for its chats, over the
  switch on the Skills page.
- **`@skill`:** naming a skill anywhere in a message loads it, like `/skill`.
- **Skill scripts:** in agent mode, the model can run a skill's scripts in the chat's folder, after
  you allow each run, in a macOS sandbox without network that can write only in that folder.
  GAPS.md G13 (code that runs on this machine) is answered this way.

**Deviations**
- Resources are attached as files instead of being mentioned in the text, so they show as chips and
  can be opened like any attachment.
- A prompt's text replaces the message for you to edit before sending, rather than being sent at once.
- Sampling answers only during one of the server's tool calls in a chat (there is no chat to answer
  in otherwise); "Allow for this chat" lasts until myllama restarts.
- `run_command` stays outside the sandbox (its guardrails and approval apply); only skill scripts
  are sandboxed.
- Sampling wasn't tried with a live model yet: Ollama was busy with another evaluation. It is tested
  against the real MCP test server and the approval flow.

**Insights**
- The SDK's example server with its demo OAuth provider made the whole sign-in testable on this
  machine: discovery, client registration, the browser's round trip and the token exchange.
- The launch token's cookie is SameSite, so a provider's redirect arrives without it: the callback
  is exempt and checks its own one-time state instead.
- sandbox-exec's "allow everything, deny network and writes" profile is enough for scripts that
  need their interpreter's files, and its denials are plain EPERM errors the model can read.
## v0.8.1 — A reranker, folder scopes, indexed documents and transcribed audio (M31)

**Timestamp** 20261202 13:00 on Day 6

**New**
- **Reranker:** a small cross-encoder on your Mac rereads the library's best 30 passages and puts
  the ones that answer first. On a 30-question test over myllama's own docs, the right passage was in
  the top five for 87% of the questions instead of 77%, and first for 63% instead of 43%, in under a
  second a search. Settings → Library → Reranker (mmarco-mMiniLMv2 by default, bge-reranker-v2-m3 as
  the stronger, slower choice).
- **Folders:** a chat can search only some of the library's folders (Tools → Library), and a project
  can choose them for its new chats.
- **Indexed project documents:** a document set to "indexed" isn't sent whole; its passages are found
  like the library's, in the project's chats, also with the Library switch off.
- **Long attachments** are indexed for their chat, so the part a question needs is found, not only
  the first pages.
- **Sound files you attach** are transcribed on your Mac with the dictation Whisper; the model gets
  the words.
- **Retrieval eval:** `just rageval` asks 30 questions of the docs at a git ref and compares the
  search with and without each reranker ([research/rageval.md](research/rageval.md)).

**Deviations**
- The reranker reads each passage in windows instead of its first 512 tokens: cut, it moved no more
  right passages into the top five than the fused order did.
- The small reranker, not the large one, is the default: as good on the eval, five times faster.
- Project documents and attachments join the library's index under a scope instead of getting their
  own search tool; `library_search` and the automatic search take the chat's scope.
- Vectors for agent memory and embedding similarity for graph merges, which ROAD had put in M31, are
  not in it.

**Insights**
- A reranker that can't see the end of a passage is worse than none for questions whose answer is
  there: windows, not a bigger model, made the gain.
- Half precision on the Mac's GPU ranked exactly as full precision did, three times faster.
- Mixing the reranker's order with the fused order gave most of the gain back.

## v0.8.0 — Privacy for images, addresses, birth dates and agents (M30)

**Timestamp** 20261202 10:30 on Day 6

### The v0.8 line

v0.8 is phase 3 of ROAD.md §5: the everyday tool. It makes what phase 2 built safe and pleasant to
use day to day, and ends in the personal assistant (M45), which answers from your knowledge graph and
explains what it used and what it didn't send online.

**The plan.** M30 opens the line because M45 needs masking that covers everything a chat sends.
Next come M31 (retrieval quality, with a reranker and an eval), M32 (MCP and skills complete), M33
(everyday polish), M36 (images, once Ollama serves image models), M46 (API integrations learned
once), then M45: v0.8.1–v0.8.6.

**What this release found.** Masking text was the easy part. The gaps were the things that aren't
text: an image of a letter, and files an agent reads with its own tools. Both are now closed where
the platform allows it, and the remaining gap (Codex's own tools) is shown, not hidden.

### v0.8.0 itself

**New**
- **Images in chats that mask** are read on your Mac (Live Text). Names on your list, names found
  and identifiers are blacked out, and the model gets that copy. An image that can't be read stays
  on your machine, and the model is told it was held back.
- **Street addresses** (German, English, French; with postcode and town, also across a line break)
  and **birth dates** (only next to "born", "geb.", "né le"…, so other dates stay) are masked, on by
  default, with switches in Settings → Privacy.
- **Agents in chats that mask:** Claude Code and Vibe read and change the folder through myllama's
  file tools, which mask what they return; their own tools, and Claude Code's CLAUDE.md, are off for
  that chat. Codex's tools can't be turned off, and the Mask menu says what it reads goes out as it is.
- The Python worker can read an image's words with their boxes and paint boxes black
  (`/ocr-words`, `/redact`); extensions' providers see `agent.ownTools`.

**Deviations**
- Vibe's own tools can be turned off (`--disabled-tools`), so only Codex keeps the gap ROAD expected
  for both.
- Images are blacked out word by word from text recognition; faces and handwriting nobody can read
  aren't covered. Without macOS text recognition, images are held back rather than sent.
- Not tried against a real online model or a live Claude Code or Vibe session: the letter went
  through the real worker and masking into a stand-in provider that recorded what it got.

**Insights**
- Live Text found every word when run directly and nothing inside the worker, because the worker
  ran it on a background thread. It now runs on the event loop's thread, and an empty result falls
  back to Vision's line boxes, so a silent failure can't let a name through.
- A birth date cue has to stop at a sentence end: "Sie ist am 12.03.1990 geboren. Termin am
  12.03.2026" masked both dates until it did.

## v0.7.12 — Fading, forgetting with a chat, and export (M41)

**Timestamp** 20261202 08:10 on Day 6

**New**
- **Fading:** facts that go unused fade into an **Archived** list on the Memory graph page, where
  they can be restored. Each use keeps a fact twice as long; profile facts and preferences never
  fade.
- **Forgetting follows what rests on it:** forgetting a memory archives the lessons and decisions
  drawn only from it. Restoring brings back its links.
- **Deleting a chat** removes for good what only it supported: its facts, relations, values,
  episode and suggestions, and its facts in the knowledge graph. What another chat also said, and
  what a branch still shows, stays; a fact it had replaced is current again.
- **Export** of agent memory as JSON (everything, with sources) and JSON-LD (what is current, as
  linked data).
- Extensions hear when a chat is deleted (`conversation_deleted` hook).

**Deviations**
- Deleting a chat deletes rather than archives: it's how you take something out of memory for good.
  memory.md is left alone.
- Links between records (`about`, `because`) go with their ends, not with the chat they were made
  in, so a lesson keeps its other episodes.
- No import yet; the graph already had its Turtle and JSON-LD export.

**Insights**
- A fact said in a second chat had been saved once, with the first chat as its only source, so
  deleting that chat would have taken it. A repeat now records the second chat too.
- Archiving closed a memory's links and restoring didn't reopen them: a restored fact was no longer
  "about" anything. Restore now reopens the links closed with it.

## v0.7.11 — Episodes, last time in a project, and reflection (M40)

**Timestamp** 20261202 04:51 on Day 6

**New**
- **Episodes:** a chat that has gone quiet for three hours, or is compacted, gets a few sentences in
  memory: what it was about, what was found or decided, what was left open. A later part of the
  chat gets its own. Chats of one question, and chats quiet for more than a week, are left out.
- **Last time in this project:** a new chat in a project starts knowing what happened in the
  project's most recent other chat, so it knows what was decided without being told.
- **Reflection:** after a project chat's episode, memory suggests the project's decisions and
  lessons in the inbox ("drawn from your chats"), each with the episode it rests on; a kept one is
  linked to it.
- Extensions can list chats and read a chat's path (`ctx.chats.listConversations`, `ancestors`).

**Deviations**
- A chat counts as finished after three quiet hours (there is no "finished" in a chat), and
  compaction writes the episode of the part it summarizes, from the messages, not the summary.
- Reflection only for projects; episodes don't go into the knowledge graph.

**Insights**
- The suggestions after each answer took an episode for a fact and offered to retire it once the
  plan changed. A record of what happened is never out of date; it is now kept out of that check
  but still used to skip a fact that only repeats it.
- With the episode in its recalled memory, llama3.1:8b answered "where are we staying?" from the
  last chat without a tool call; the card line is enough.

---

## v0.7.10 — A wiki the model keeps (M44)

**Timestamp** 20261201 23:52 on Day 5

**New**
- **The wiki:** each knowledge graph keeps a page for each important thing in it, written by a local
  model from the places the graph found it. Every sentence has footnotes with the quote and a link
  to the file, chat or document. A thing found in at least two sources gets a page (up to 25 per
  graph); **Make a wiki page** gives any other entity one, and **Remove from the wiki** takes it out.
- **Pages keep up:** after each extraction (library files, a chat's documents, a memory you accept),
  the pages of what it mentions gain paragraphs from the new sources, in the background;
  **Update the pages** does it now.
- **Your edits stay:** an update only adds paragraphs and never changes a line of the page. Pages
  are canvas documents, so **Edit** opens them with their versions and a diff of what each update
  added.
- The wiki is on the Knowledge graph page, and a project's **Wiki** view shows its graph's wiki.
- Footnotes in Markdown stay in the page and read "1,2" when two follow each other.

**Deviations**
- Add-only instead of revisions you approve: simpler, and safe for your edits by construction; the
  price is that a page doesn't notice when a source changes its mind.
- No lint for contradicting or outdated paragraphs and no links between pages, which the methods
  survey suggested; pages aren't sent to chats.

**Insights**
- A cut-off excerpt invites a guess: llama3.1:8b turned "the Elb…" into the Elbphilharmonie. Cutting
  excerpts to whole sentences stopped it.
- The graph keeps several windows on one passage as separate mentions; a page offered all of them
  cited one sentence five times. Counting overlapping windows once (shared word triples) fixed it.

---

## v0.7.9 — Names in answers, and the graph fed from chats (M43)

**Timestamp** 20261201 23:03 on Day 5

**New**
- **Names in answers:** what the knowledge graph knows is underlined where an answer first names it.
  Hovering shows its type, description, where it was found and its relations; a click opens the
  graph around it in the canvas, next to the chat. Names in code, links and math are left alone,
  and a name is found however the answer spells it ("Zürich" for "Zurich").
- **Chats feed the graph:** a memory suggestion you keep (v0.7.8) goes into the graph as things and
  relations, cited to the chat. The documents attached to a message and the canvas documents an
  answer writes are read by the graph's own extraction, each as a source of its own that links back
  to the chat or the document.
- A chat uses its project's graph, else the default one.

**Deviations**
- No second extractor reads chats for the graph: it takes what you confirm in memory, as planned in
  M39, so a fact said in passing reaches the graph only once you keep it.
- Chats feed only a graph that already has entities, so a graph nobody built isn't started from a
  chat; texts under 200 characters and unchanged documents aren't read.
- A chat, an attachment or a canvas document gets a negative file id, so places, citations and
  exports needed no change beyond the link and the name.

**Insights**
- Matching names in the browser missed what the server's accent folding found; letting the server
  return the words it matched fixed it without a second matcher.
- llama3.1:8b reads a short note into the graph in under half a minute, but makes "Harbour Lights"
  and "Harbour Lights project" two things; the merge suggestions are where that gets cleaned up.

---

## v0.7.8 — Memories suggested after each answer (M39)

**Timestamp** 20261201 22:45 on Day 5

**New**
- **Suggested memories:** after each answer a second pass reads what you said and suggests what to
  remember: facts, preferences, decisions, values of things and relations between them, each with
  your words it rests on and the date it became true. They wait in an **inbox** at the top of the
  Memory graph page, and a chip in the answer's action row shows the ones from that turn. Keep,
  edit or drop each, or keep all.
- **Checked against what memory holds:** a suggestion says when it updates or contradicts a memory
  in agent memory or a line of memory.md. Keeping an update retires the old one (its history is
  kept); a contradiction asks which to keep. A separate check lists memories the turn shows are out
  of date ("No longer true: …"), so a move retires the old address even when the chat model already
  saved the new one.
- **Settings → General → Memory:** suggestions on or off, which ones wait for you (all, only
  inferred ones, none), and the model that reads the turns (a local one).
- "me", "I" and "you" in memories are one thing, the user; dates show on recalled facts.
- `memeval --suggest on|off`; the memory of each question is dumped next to the answers.

**Deviations**
- Gate: every suggestion waits for confirmation by default, not only inferred ones (your choice);
  `memory.confirm` changes it. Contradictions and memory.md changes always wait.
- The out-of-date check is a second model call: asked in one prompt with extraction, qwen3.8
  returned nothing for it.
- No second extractor for the knowledge graph: M43 takes the suggestions you keep.

**Insights**
- The eval did what M38 asked of it: memory with suggestions scores 57% instead of 30% on the same
  30 LongMemEval questions (knowledge update 73%, temporal reasoning 40%), and no question is left
  with nothing saved. Most of what remains is dates: a turn whose date isn't stated falls back to
  the day it is read.
- Quotes keep extraction honest: a suggestion counts as yours only when its quote is found in your
  message; 441 of the 461 kept in the eval were.
- llama3.1:8b is not reliable at saying what is out of date; qwen3.8 is, with an occasional false
  alarm (a visit still planned flagged as past).

---

## v0.7.7 — Web pages read as their main text

**New**
- **Pages are read as their main text** in Markdown: headings, lists, tables and code kept; menus,
  cookie banners, footers and the page's own footnote markers dropped. The extraction worker does it
  with trafilatura when it runs, and Readability does it when it doesn't, so reading a page never
  waits for the worker. This applies wherever myllama reads a page: `web_fetch`, deep research, the
  citation check and the project templates.
- **Linked PDF and Office files** are read through the file pipeline, like attachments, instead of
  being refused.

---

## v0.7.6 — Due diligence on a deal room, the first project template (M27)

**Timestamp** 20261201 14:14 on Day 5

**New**
- **Project templates:** research strategies as files. The **Templates** page makes a project from
  one; the project keeps an editable copy.
- **Due diligence on a deal room:** index the folder, sort the documents, extract parties, contracts,
  obligations, amounts and dates into the project's own knowledge graph, check eight risks, seed the
  Research tab, and write a cited report. A project's **Template** view shows each step and can run
  any of them again.
- **A checklist that escalates:** each point is answered from the deal-room files, then the web,
  then a deep research run, as far as the template allows for it, until the answer is good enough
  (decisive, cited, quotes found in the sources, confident enough). Every attempt is shown.

**Deviations from the plan**
- Templates don't run sub-agents (M22), and there is no separate Q&A log.

**Insights**
- The template runs on what M15–M17 built: the knowledge graph with an ontology and a project's
  research basis, and research runs in the project. It needed three contract additions to reach them
  from another extension (graph setup, research runs started on the server, the search provider).
- The criteria for a good checklist answer are mechanical (a decisive status, sources, quotes found
  in them, confidence). They catch invented quotes, not misreadings: llama3.1:8b called the
  exclusivity clause "fine", while qwen3.8:27b got all seven risks right from the deal room.
- The first live run escalated two points to the web because of a made-up quote and an unreadable
  reply, so answers that fail only on form are now asked for again at the same level before
  escalating.
- Checked live with an invented six-document deal room through the Templates page. A web search
  for a made-up company returned pages on unrelated real ones, which the model left uncited.
  422 tests pass.

---

## v0.7.5 — A question tree for research in a project (M17, second part)

**Timestamp** 20261201 13:23 on Day 5

**New**
- **A Research tab in each project:** a tree of research questions with notes, a model and limits
  per question. The model suggests sub-questions for an open question and follow-ups for an answered
  one; you accept, dismiss, edit, nest and reorder them.
- **Each question runs as its own research chat** in the project, starting from the project's
  research basis; the tab shows its progress, short answer and the graph entities it names, and can
  skip its clarifying questions.
- **One report from the answered tree:** their findings merged under the questions, with one
  numbered source list, in a project document.
- **Claims linked to entities:** each answered question's cited sentences, with their sources and the
  graph entities they name; an index of the entities across all findings shows what the research
  says about each.
- **Run branch:** every question in a branch without a finished run, at once, without clarifying
  questions. Research runs now go two at a time across myllama; the others wait as "queued".

**Insights**
- A question runs through the normal send endpoint rather than a new server path, so clarifying
  questions, plan review, steering, resume, masking and the graph basis came for free. The tab only
  had to keep which answer runs a question and let go of the stream once the job had started.
- Branch runs made the number of research jobs open-ended, so jobs now queue beyond two at a time
  across myllama, not only for the tree.
- Checked live with llama3.1:8b on a test instance with an invented deal room: suggestions,
  accepted sub-questions run as project chats, Skip questions, a branch of three runs with one
  waiting its turn, 31 claims indexed by entity, and the tree's report. With llama3.1:8b the tree's
  report had no citations; with qwen3.8:27b it cited its sources. Both repeated details the 8b runs
  had invented, which the claims view makes easy to check against the cited file. 417 tests pass.
- Main renumbered and split the design docs twice while this was open; the research design text is
  now in `docs/design/08-research.md`.

---

## v0.7.4 — Deep research starts from the knowledge graph (M17, first part)

**Timestamp** 20261201 12:56 on Day 5

**New**
- **Deep research starts from the knowledge graph:** with the Library on, the planner gets a part of
  a knowledge graph (entities, relations, where each was found) and builds sub-questions around its
  entities; each researcher gets what the graph says about its part, to check; the report's first
  section is the graph part, citing its files and pages. The run's card says where it started from.
- **A project's research basis:** on the project page, which graph and state, entity types,
  relations, library folders, steps around the named entities and how many entities a project's
  research starts from, with a preview for a question. Kept in the project's `knowledge-graph.yaml`.
- **For one run:** next to Research, another graph or no graph. Outside projects, a run starts from
  what the question names in the graph chats use.

**Deviations from the plan**
- M17 is built in two parts: this one, the graph as the basis; the question tree comes next.

**Insights**
- The research extension reaches the graph through a contract (`knowledgeGraph`), like the RDF
  parsers in v0.7.3, so neither extension needs the other to load.
- Checked live with llama3.1:8b on a test instance with a small, invented deal room: the project's
  preview kept to the deal's organizations and documents, and a run started from 6 entities and 7
  relations and planned sub-questions around the graph's parties and advisers. The 8b model's report
  cited library passages for the same facts rather than the graph's places, so that the graph's
  places are cited is shown by a unit test only. 411 tests pass.
- Another session split DESIGN.md into `docs/design/` while this branch was open; the merge moved
  this change's design text into `docs/design/functionality.md` (now split, see `docs/design/07-knowledge-graph.md`).

---

## v0.7.3 — Ontologies, Obsidian vaults, named graphs and snapshots (M16)

**Timestamp** 20261201 12:13 on Day 5

**New**
- **Import an ontology or vocabulary** on the Knowledge graph page: OWL, SKOS or other RDF (Turtle,
  N-Triples, TriG, N-Quads, RDF/XML, JSON-LD) or a CSV term list. Its classes and properties become
  the graph's schema, its terms entities the graph keeps, and extraction uses their names and types
  where a passage names them. Each import of a name is a version; a graph uses one.
- **Type hierarchies:** an ontology's subclasses and subproperties (or `researcher < person` in the
  schema) ask the model for the most specific type, keep the narrower type when an entity has two,
  include narrower types when filtering by a broader one, and show as a type tree in the taxonomy
  and as `rdfs:subClassOf` in the exports.
- **Several graphs** with their own files, ontology and model; one is used in chats. **Snapshots**
  freeze a graph read-only with its ontology version and model; documents and exports say which
  graph, snapshot and ontology they came from.
- **Obsidian vaults** (library folders with an `.obsidian` folder): notes, links, tags, aliases and
  typed properties go into a graph without a model, and notes for entities can be written back into a
  folder of the vault after you've seen each as a diff. myllama only changes notes it wrote itself.
- A new extension, **RDF parsers** (`rdf`), holds the RDF libraries (n3, rdfxml-streaming-parser,
  jsonld); nothing is fetched from the web.

**Deviations from the plan**
- The model-kept wiki moved to its own milestone, M44.
- A vault is recognised by its `.obsidian` folder, not by a root type in config.yaml.
- Not used from ontologies: datatype properties and OWL reasoning beyond the hierarchy. A project
  can't pick its own graph yet; one graph is used in chats.

**Insights**
- Keeping the RDF parsers in their own extension needed one small kernel addition, `provided(name)`,
  so an extension can use another's contract. The knowledge graph imports CSV without it.
- Checked live on a test instance with llama3.1:8b: a SKOS vocabulary joined the mentions extraction
  found to its terms, a three-note vault gave five entities and seven links, a snapshot opened
  read-only, and one note was written back after review. Trying the `a < b` schema syntax in the
  browser showed the type filter's counts left out narrower types; fixed before the merge. 405 tests
  pass.

---

## v0.7.2 — Deep research reads the library

**Timestamp** 20261201 10:15 on Day 5

**New**
- **Deep research uses the library:** with the Library on, each sub-question also searches your
  library (four passages, with the knowledge graph's other names), and the report cites your files
  next to web pages. Without web search set up, it researches your library alone.

**Deviations from the plan**
- ROAD.md M17 makes a selected part of a knowledge graph the basis of a research run. This release
  only adds the library to the searches; the planner doesn't get the graph yet.

**Insights**
- This change was meant for v0.7.1, but its commit reached the PR after the PR was merged and
  tagged, so it came in through its own PR (#11). Before merging, check that the branch has nothing
  newer than what was reviewed.
- Checked live with qwen3.8:27b: a five-part report about myllama's extensions, drawn from the
  library and cited. DuckDuckGo returned no web pages on that run, so the order of mixed library
  and web sources is checked by a unit test only. 394 tests pass.

**Technical debt** (still open from v0.7.1)
- Deep research doesn't get the Knowledge graph part (M17).

---

## v0.7.1 — The knowledge graph in chats, first part (M42)

**Timestamp** 20261201 10:02 on Day 5

The first part of bringing the knowledge graph into the rest of myllama: chats use it with the
Library on. ROAD.md M43 (entities in answers), M16 (named graphs and snapshots) and M17 (deep
research from a selected part of a graph) follow.

**New**
- Knowledge graph: **In the graph** next to the file filter, and the file count at the top of the
  page, show only the files the graph was built from.
- **The knowledge graph in every chat** with the Library on (M42): the things a message names come
  with what the graph knows about them, as a **Knowledge graph** part of the context, whatever the
  model. Library searches also look for the graph's other names, so "RRF" finds "Reciprocal Rank
  Fusion".
- The places in that part are **numbered sources** like library passages, so the answer cites them
  as chips that open the file at the quote. The answer's sources say "knowledge graph", and its
  details list the entities the part was about.

**Technical debt** (M42, left for later)
- **No switch of its own:** the Knowledge graph part is on whenever the Library is; turning it off
  means turning off the extension, with its page and tools.
- **Crude matching:** exact names and aliases only, so misspellings and other word forms aren't
  found. Generic one-word entities from a weak extraction ("web", "server") match many messages and
  use the budget; nothing skips names too common in the library to mean something.
- **Search expansion isn't shown:** the search row names the query, not the other names searched too.
- **Not measured:** checked by hand on one question; no evaluation shows better answers or retrieval
  (fits M31's retrieval eval or the M38 harness).
- **Not covered:** deep research builds its own prompts and doesn't get the part, and it searches only
  the web, never the library (ROAD.md M17 makes a selected part of a graph its basis); Claude Code and
  Codex should get it through the same assembly but weren't tested; models that call tools get the
  part and the graph tools, partly the same information twice.
- **Fixed in code:** eight entities and 800 tokens, with no setting.

---

## v0.7.0 — Agent memory, its evaluation, and a knowledge graph from the library (M37, M38, M15)

**Timestamp** 20261201 08:30 on Day 5

### The v0.7 line

v0.7 is phase 2 of ROAD.md §5: research and knowledge. It works on two of the research questions in
IDEA.md: how reliable and predictable small local models are (Q1), and which memory and context
structures help them (Q2). Everything in the line is built as extensions on the v0.6 API.

**The plan.** M37 opens the line with a memory store that M15–M17 can build on, and M38 follows at
once, so every later memory change is measured. v0.7.0 carries those two and M15, the knowledge graph.
Next come M39 (memory the system extracts itself), M16 (ontologies and Obsidian vaults), M17 (the
research workspace), M40 and M41 (episodes and forgetting), and M27 (the deal-room template) as the
test case for all of them: v0.7.1–v0.7.8.

**What this release found.** Memory works only as well as the model's saving. In the first
evaluation, memory gave qwen3.8 30% of the answers that long context gives at 93%, because the model
saved facts in too few chats. Grounded extraction, as the knowledge graph does it, is where M39 goes
next.

### v0.7.0 itself

**New: agent memory (M37)**, merged before v0.6.6 and released here
- **Long-term memory** (`extensions/agent-memory`, on by default): things, relations, facts and typed
  values (dates, amounts, numbers) for you, a project or a chat. Values keep their history, so a
  corrected end date still shows what it was before.
- Models that call tools write and read it with `memorize`, `relate`, `set_attr`, `recall`,
  `query_memory` and `forget`.
- Each turn gets a **Recalled memory** part of up to 1,500 tokens, with what the message touches. It
  comes after the stable start of the prompt, so prompt caching still works.
- The **Memory graph** page lists what is kept, with sources, and forgets on request.
- The tools, the recall part and the page use one `MemoryBackend` interface, so a memory library
  could replace the store.

**New: memory evaluation (M38)**
- **`just memeval`** measures agent memory. It runs LongMemEval questions against fresh myllama
  instances in three conditions: with memory on, with the history pasted into the question (the
  control) and with no history.
- Each answer states its confidence. A local judge model scores it with LongMemEval's prompts.
- The report gives accuracy, calibration error and Brier score per model, condition and question
  type. Runs continue where they stopped.
- Results of the first run: [research/memeval.md](research/memeval.md).

**New: knowledge graph from the library (M15)**
- **Knowledge graph** (sidebar): pick library files and a model, and myllama extracts the entities
  and relations they talk about, each linked to the file, page and sentence it came from. It runs in
  the background, can be stopped and continues where it stopped.
- From the graph: a **glossary** and a **taxonomy** as canvas documents with file-and-page links, an
  interactive **graph** in the canvas (filter by type, find, click for sources, show relations), and
  exports in Turtle, JSON-LD, CSV and GraphML.
- Names that may be one thing ("KG" and "Knowledge graph") are suggested for merging; a **schema**
  (types and predicates) can limit what is extracted.
- With the Library switch on, models that call tools can answer from the graph (`graph_search`,
  `graph_neighbors`), citing the same sources.
- **Update** keeps the graph in step with the library: files that changed or didn't finish are read
  again, files gone from the library are taken out, new ones are added if you want, and **read all
  again** starts over after a new schema or model.

**Also new**
- **Links open at the quote:** a source link from the graph or a library citation opens the file's
  text at the passage and highlights it, in Markdown files as in PDFs.
- **Runaway replies are stopped:** a reply whose end repeats the same block four times, or that
  streams more than `defaults.maxReplyChars` (250,000 characters), is cut off with a note. A stray
  `<think>` or `</think>` in the visible text is removed.
- The **user guide** is ordered by topic, each topic with its own limits.

**Deviations from the plan**
- M37: no real model had called the memory tools before M38 did; the recall budget is fixed in code,
  and records don't link to the exact message they came from.
- M38: the pilot showed llama3.1 putting short replies into the canvas, which left the chat answer
  empty; the evaluation turns the canvas off. One qwen3.8 answer repeated itself for 2.2 hours (1 MB)
  and overflowed the judge; the judge now sees the first 8,000 characters and the report lists such
  runaway answers.
- M15 is an extension with its own tables, not a core migration. It reads library files only (not
  attachments, canvas documents or chats), with one graph for the library, not one per project. The
  model names the entities and grounding checks them against the text, instead of M13's detector
  finding spans first; merges are suggested from names, not embeddings (those come with M31).

**Insights**
- Memory as built recovers a fifth of what long context gives (qwen3.8: 30% against 93%), and the
  loss is in saving, not recall. Extraction by the system comes next (M39).
- Grounding does the work a span detector would: the model's names are kept only where the text has
  them, which drops what it made up. Ten documents took 20 minutes with qwen3.8:27b, with 274
  entities, 230 relations and no errors.
- The taxonomy is as good as the text's "is a" sentences: on myllama's own docs it came out thin
  (26 "part of", 3 "is a").
- A reply that only repeats itself wasn't stopped by anything in the round loop; the evaluation found
  it, and the reply guard now does.
- Extraction looked dead for the first minute: the status sat above the file list, out of view, and
  the first part waits for the model to load. Status under the button and a spinner fixed it.
- 383 tests pass.

---

## v0.6.6 — myllama signs the browser in by itself

**Timestamp** 20261130 00:02 on Day 4

**New**
- **Starting myllama opens it in your default browser, already signed in** (`just dev`, `just start`).
  It doesn't when you're connected over SSH, when a signed-in tab was used in the last ten minutes (it
  reconnects by itself), or when the dev watcher restarts the server. `server.openBrowser: false` (or
  `MYLLAMA_OPEN_BROWSER=off`) turns it off.
- **A browser that isn't signed in shows a Sign in button** instead of instructions: the server opens
  the sign-in link in the default browser, and the page follows once that signed it in. `just open`
  remains for a browser that isn't the default one.
- **Also in this version: agent memory (M37), not released yet.** It was merged before this change,
  so its extension (`extensions/agent-memory`, on by default) and the research notes in
  `docs/research/` ship here already. Its own release notes come with a later version.

**Deviations from the plan**
- M26 asked people to open the link the server printed, or run `just open`. That was protection people
  had to understand before they could use myllama; now they never see the token.

**Insights**
- The button is safe for anyone to press because the server never answers with the token: it only
  makes the default browser open the link, on one of myllama's own UI ports. Taking the port from the
  request instead would have let a program listen on a port of its own and receive the token.

---

## v0.6.5 — An OpenAI-compatible API for other apps; the launch token (M26)

**Timestamp** 20261129 19:10 on Day 3

**New**
- Other apps on this computer (editors, scripts) can use myllama's models at
  `http://localhost:7331/v1` (`/models`, `/chat/completions`, streamed or not), each with its own key
  from **Settings → Other apps**. A request gets its project's prompt and masking and the budgets;
  usage is recorded with the app's name (kind `api`) and shown per app.
- **myllama now has to be opened from its link** once per browser: the server prints it when it
  starts, and `just open` opens it. After that the browser stays signed in for a year and bookmarks
  work; Settings → Services → *Sign other browsers out* makes a new link. Other programs can't use
  myllama's own API (`/api`) without it. `security.launchToken: false` turns it off.
- Extensions can serve endpoints for other programs at a path of their own (`publicPath`,
  `publicRoutes`), and read a project's system prompt and its masking for a request outside a chat.
- Phase 1 of the roadmap is done (M34, M35, M14, M19 v1, M25 without images, M26).

**Deviations from the plan**
- myllama's own tools (skills, the library, web search) aren't offered to requests from other apps;
  their own tools pass through.

**Insights**
- The first public mount, `app.route("/", …)`, would have put the extension's on/off check in front of
  every path on the server; mounting at the path the extension names keeps it to `/v1`.
- Spelling a listed name backwards is a simple test of masking: the model can only reverse what it
  was sent, and myllama can't restore a reversed placeholder.

## v0.6.4 — GGUF models from Hugging Face; speech as audio files (M25, without images)

**Timestamp** 20261129 17:50 on Day 3

**New**
- Settings → Local models → **From Hugging Face**: paste a repository (`user/repo` or its address) to see
  its GGUF quantizations with their sizes and whether a vision projector comes along, and pull one
  through Ollama as `hf.co/<repo>:<quant>`. Only the repository's file list is read from Hugging Face.
- A `text_to_speech` tool (voice extension): with Kokoro set up, a model asked for a recording makes a
  WAV on this computer, which plays in the answer and downloads from there.
- Tool results can carry files (`files` on the tool call; `ctx.uploads.add()` for extensions), and
  uploads have a new kind, `audio`: kept as they are, served inline, and described to models as
  something they can't listen to.
- Built on a branch (`m25-multimodal`) and merged through a pull request.

**Deviations from the plan**
- Images are moved to a new milestone, M36: the Ollama here (0.40.17-rc3) refuses image models over
  its API (400 "image generation models are not currently supported"), and Ollama documents image
  generation only for its command line.
- No sounds or music: there's no local model for them here.
- No vision GGUF was pulled (no download), so "describes an image" is untested.

**Insights**
- The availability check `problem() ?? "…"` read Kokoro's `null`, which means "can speak", as missing,
  so the first live run failed nine times in a row while the tests passed: the tests gave the tool its
  check directly, not through the extension's wiring.
- Ollama already pulled `hf.co/…` names; what was missing was knowing what a repository has and how
  big it is before a multi-gigabyte download.

## v0.6.3 — Python notebooks in the canvas (M19, v1); publishing prep

**Timestamp** 20261129 17:05 on Day 3

**New**
- Notebooks (M19, v1): a canvas document type, Markdown whose ```python fences are cells, which
  models write and edit like any document. The canvas runs the cells (▶, **Run all**, **Restart**)
  with Pyodide 314.0.8 from cdn.jsdelivr.net, in a Web Worker inside an iframe sandboxed without
  same-origin that can reach only the CDN; the chat's attached files are at `/data/<name>`. Printed
  output, the last value (DataFrames as tables), matplotlib charts and errors are kept per version.
  Built as an extension (`extensions/notebook`); the core gained the `notebook` type, the
  `documentViews` slot and `canvasTypes` on the `context` hook.
- `docs/extensions.md` describes the extension mechanism and the extensions available.
- Publishing prep: `THIRD-PARTY-NOTICES.md`, the Library screenshot without a personal path, test PDFs
  built without PyMuPDF; a PDF cached from another PDF engine is extracted again on Rebuild index.
- New features now reach main through pull requests (SDLC.md); this is the first, gregoryyy/myllama#1.

**Deviations from the plan**
- Only the chat's attachments are handed in; library files and allowed URLs, and the model seeing the
  outputs, come later.

**Insights**
- A notebook as Markdown with fenced cells, not a JSON format, kept everything else working: the
  canvas's edit tags, diffs, versions, export and the context models see. The outputs live beside the
  versions instead of in the text.
- The sandbox is an iframe without same-origin plus a CSP that allows only the CDN: a cell couldn't
  reach myllama's API, the server's port or another site, and the data it gets is what the app posts.
- A local model wrote a working notebook, then a bug of its own, then tried to call a tool named
  `edit` instead of writing the edit tag; the notebook made the bug visible right away, and version 1
  still shows it.

## v0.6.2 — Clarifying questions for deep research (M14); Apache-2.0; pdfplumber

**Timestamp** 20261129 16:12 on Day 3

**New**
- Deep research asks first when a question is vague (M14). The model returns two to four questions
  (scope, time range, region, depth, what the report is for), each with the answer it would go with,
  and the run pauses (`awaiting_answers`). The research card shows them with those answers filled
  in: **Start research** sends what's there, **Skip the questions** goes on without. The answers go
  into the job's input, the plan and the report; a specific question goes straight to planning.
  `research.clarify: auto | off` in config.yaml.
- myllama is licensed Apache-2.0 (`LICENSE`, `NOTICE`, a license field in every package and the worker).
- The Python worker reads PDFs with pdfplumber (MIT). PyMuPDF (AGPL-3.0) became an optional extension,
  `just extension add pymupdf`, through the worker's new `addRuntime()` in the extension API.
- `extensions/subscriptions/` is now `extensions/optional/`: the subscription providers and PyMuPDF,
  each added by the user at their own risk.

**Deviations from the plan**
- The questions are answered in the research card only; an answer typed in the composer is a new
  message.

**Insights**
- The first prompt asked for "the answer you would assume", and the model wrote every suggestion as
  "Assume …". Asking for the answer itself, with an example, fixed it; the wording of a prompt
  shows up in the UI word for word.
- With a local 40B model the step costs about 15 seconds, and the answers changed what was researched:
  "Portugal, from 2020 to today" turned both sub-questions of the plan to Portugal since 2020.
- Committing a shared file by path still takes every change in it: another session's commit of
  `extension-api/server.ts` took this milestone's half-done lines along, and main didn't typecheck
  until the rest was pushed. A file both sessions edit needs `git add -p`.

## v0.6.1 — Subscription providers as extensions at the user's own risk (M35)

**Timestamp** 20261129 15:35 on Day 3

**New**
- Claude Code, Codex and Mistral Vibe are provider extensions in `extensions/subscriptions/`, apart from
  the core and off until the user adds them: `just extension add claude-code` (or `codex`, `vibe`)
  links one into `~/.myllama/extensions`; `just extension remove` takes it out.
- Each one's manifest names whose terms apply, links them and says what it uses. Settings → Providers
  shows this and runs the provider only after "Accept and use at my own risk"; the acceptance is stored
  in `providers.yaml` (`termsAccepted`) and can be withdrawn. A provider whose extension isn't added
  says so, with the command.
- The extension API has a provider slot (`providers()` returning `{ type, create }`).
- `@myllama/providers` no longer depends on the Claude Agent SDK or the Codex SDK; they are
  dependencies of the extensions only.
- The Claude Code extension runs the user's installed `claude` when one is on the PATH.
- `just licenses` lists the npm packages' licenses and flags the ones to check; `--notice` writes a
  third-party notice. Part of preparing the core for MIT or Apache-2.0
  ([research/open-source-licensing.md](research/open-source-licensing.md)).

**Deviations from the plan**
- Claude Code still runs through the Agent SDK rather than the CLI's own stream protocol. Replacing it
  needs myllama's tools served over HTTP MCP and approvals through `--permission-prompt-tool`; with the
  extension separated and at the user's risk, that is left for later.
- The subscription type names stay known to the core: agent mode, billing and labels key on them.

**Insights**
- The extension API from M34 took a new kind of extension with one added method and a manifest field;
  the registry change was the only core change of substance.
- Separating the risky part made the open-source question smaller: the core's licenses are all
  permissive except PyMuPDF in the optional worker.

## v0.6.0 — Features as extension packages (M34)

**Timestamp** 20261129 15:30 on Day 3

### The v0.6 line

v0.6 makes myllama extensible from inside: features become packages written against a versioned
extension API, and the milestones of phase 1 (ROAD.md §5) are built on it. v0.6.0 moves six existing
features out; M35 (the subscription providers as extensions), M14, M19, M25 and M26 follow as
v0.6.1–v0.6.5.

**Why now.** After v0.5 the code had packages but every feature was still wired into the app by hand:
a list of features in the backend, and its tabs, buttons, pages and cards written into Settings, the
composer, the chat and the sidebar. The next milestones each add a feature with UI (a notebook canvas,
image generation, an endpoint for other apps), so they need a place to plug in, and the core needs a
boundary it can keep stable.

**The decisions** (GAPS.md G17, ARCH.md §2.1): first-party extensions as packages in `extensions/`,
loaded at startup; a narrow context instead of the kernel's objects; routes under `/api/ext/<id>`;
UI slots chosen from what the six features needed, not from a guess at what others might; extensions
a user installs while myllama runs wait for the security review (M28), since code in the server runs
with the user's rights.

### v0.6.0 itself

**New**
- Voice, highlights and notes, memory, deep research, API tools and starred answers are packages in
  `extensions/<name>`, each with a manifest, a server part, a browser part and its tests. They use
  `@myllama/extension-api` and `@myllama/ui`, never the apps; a test checks.
- `@myllama/extension-api` (API version 1): the manifest; the server context (`config`, `broadcast`,
  `secrets`, `chats`, `db`, `projects`, `documents`, `worker`, `models`, `search`, `budgets`,
  `privacy`, `provide`); the browser slots (Settings tabs, pages with a sidebar link, an app component,
  a chat badge, a project section, and `useChat`, which adds composer items, a bar above the composer,
  header actions, an overlay, buttons and a block per message, slash commands, request fields and its
  own Stop).
- `@myllama/ui`: icons, the settings kit, requests, live events, navigation and the app's file editor
  (through `host`), shared by the app and the extensions.
- The six features' endpoints moved under `/api/ext/<id>` (`/api/voice` → `/api/ext/voice`,
  `/api/starred` → `/api/ext/stars`, `/api/annotations` → `/api/ext/notes/annotations`, …).
- Turning a feature off (Settings → Services or `features.disabled`) works at once: its hooks, tools
  and extension endpoints stop; its part of the page goes on the next reload. Turning one on that
  didn't start needs a restart, and Services says so. Stars and deep research can now be turned off.
- Services lists extensions with their description, and a broken one with its error; myllama starts
  without it.

**Deviations from the plan**
- The tool contract stayed in `tools`; the API re-exports its types.
- Extensions get the database but no migrations of their own yet. The tables the six used
  (annotations, stars, research jobs) stay in the core's migrations, since existing databases have them.
- The composer's Tools menu still lists API operations itself, asking the apis extension only while it
  is on.

**Insights**
- Deep research was the most tangled: the chat knew about it in five places (two stream kinds, Stop,
  the composer switch, the compare check, the card). Each became something generic (`follow(url)`, an
  extension's own Stop, request fields, `provide("research")`), and none of them is research-specific
  now.
- Turning off while running cost two filters, because M20 already recorded which feature registered
  each hook; tools got the same record.
- Slots as a React hook (`useChat`) work because the list of extensions is fixed for the page's life:
  each runs its hooks in the same order every render. Changing that list needs a reload.
- Each extension's browser part is its own chunk in the build, loaded only when it's on.
- Two sessions shared one checkout: a plain `git commit` in the other session took this milestone's
  staged files into its own commit (`3bb8819`, "Docs: research notes on PDF extraction…"). Nothing was
  lost, but the history carries M34 under that message; sessions in one checkout commit by path.
- Verified on the test instance: all six load and run; starring and the Starred page, a highlight
  painted after its live event, the Notes page and both exports, `/remember`, the Memory, Voice and
  APIs tabs, a project's memory, and a research run started and stopped from the composer. Stars off:
  its endpoint answered 404 at once, its button and page were gone after a reload, and it came back
  without a restart. 311 tests pass.

---

## v0.5.2 — Static analysis measures coupling and package structure; just setup

**Timestamp** 20261129 14:59 on Day 3

**New**
- No change in behaviour.
- `just setup` prepares a fresh clone: it checks Node 24 and pnpm, installs the packages and lists
  which model tools (Ollama, Claude Code, Codex, Vibe) and optional tools it finds.
- The analysis moved to `utils/sca/` (`metrics.mjs` and its test). It now also reports:
  - propagation cost: the share of the code's lines a file depends on, directly or indirectly,
    weighted by lines so that splitting a file doesn't count its code twice;
  - per package: internal and outgoing imports, the internal ratio, cohesion H, layer, parts (groups
    of its files that import each other) and entry files;
  - Newman's modularity Q for the whole split, with `modularity()` able to score any proposed
    grouping.
- `docs/code-metrics.md` is now [static-analysis.md](static-analysis.md). It compares v0.4.4, v0.4.5 and
  v0.5.1 and keeps only the rows each step changed.

**Deviations from the plan**
- The planned regrouping of the small packages was not done. Eight scored groupings moved Q by at most
  +0.015, and the bundle packages stay as they are (GAPS.md G29).

**Insights**
- The first comparison looked as if the restructure had changed nothing. It was measured correctly:
  v0.4.5 → v0.5.1 left all 4,579 functions unchanged while 165 of 197 files moved, so function metrics
  couldn't move. A restructure needs coupling measures; propagation cost showed a 15% gain.
- Modularity Q rated the new split worse (0.44 → 0.37). The code wasn't worse (Q 0.46 under the old
  boundaries); Q penalises a layered design, where a library used by many files is the intent. For
  layers the useful measures are layers, parts and entry files, and they found the real point: four
  packages are themed bundles, not modules.
- Choosing the metric is part of the analysis: the first two measures each pointed at a change
  that wouldn't have helped.

## v0.5.1 — The backend's remaining parts in packages; the code analysis compared

**Timestamp** 20261129 13:55 on Day 3

**New**
- No change in behaviour.
- Two more packages: `stats` (usage events, prices, statistics, budgets) and `documents` (canvas
  documents and the `<document>`/`<edit>` stream parser and writer).
- `retrieval` now holds the library index, uploads and the extraction-worker client, which take their
  settings and providers through two small interfaces (`LibraryConfig`, `LibraryProviders`); the
  event bus moved to `kernel`; the API tools (M18) to `agents`.
- The backend's 16 route files are in `apps/backend/src/routes/`. Its top level went from 43 to 17
  files.
- The code analysis measures packages now (Ce, Ca, instability, abstractness, distance from the main
  sequence), follows `@myllama/…` imports in the cycle check, prints raw numbers with `--json` and
  measures another checkout with `METRICS_ROOT`. docs/static-analysis.md compares v0.4.5 with v0.5.1.

**Deviations from the plan**
- Context assembly (`context.ts`) stays in the backend: it needs settings, projects, project
  documents, skills and the providers, so moving it would need five interfaces just to move the
  coupling (GAPS.md G19). `projectDocs.ts` stays with the projects code it builds on.

**Insights**
- From v0.4.5 to v0.5.1 complexity didn't move (4,579 functions, highest 49); structure did: import
  cycles 4 → 0, packages 5 → 15, the backend app 16,833 → 9,301 lines, the largest folder 61 → 26
  files, the largest file 1,496 → 784 lines.
- The package metrics point at the next step: `tools` is depended on by four packages but mostly
  concrete (D 0.48); separating the tool contract from the built-in tools would fix that. `common`
  scores the "zone of pain" (D 1.00) but is 100 lines of settled helpers.

---

## v0.5.0 — Packages for the backend and frontend and the server's parts

**Timestamp** 20261129 13:52 on Day 3

### The v0.5 line

v0.5 turns the server's 61-file folder into packages with declared, acyclic dependencies, gives the
frontend feature folders, and splits the three largest files. Nothing a user sees changes; what
changes is where code lives and what may depend on what.

**Why now.** The analysis after v0.4.5 found the complexity hotspots fixed but the structure not: one
folder with 61 server files, four import cycles, a 1,496-line type file, and every new milestone
adding to the same places. The coming milestones (graph and research M15–M17, multimodal M25,
templates M27) each add a domain, so they need homes first.

**The decisions** (GAPS.md G17–G19): `apps/backend` and `apps/frontend` instead of a top-level `src/`
(which would give `src/backend/src`); `packages/` for everything shared, including the server's parts;
packages export their modules by path (`@myllama/privacy/pseudonyms`) and never import the backend;
what needs the whole app (the wiring, context assembly, settings, projects, skills) stays in the
backend.

**What the line delivers**
- v0.5.0: the rename; the four import cycles broken; nine packages (`common`, `tools`, `privacy`,
  `store`, `retrieval`, `research`, `agents`, `kernel`); frontend components in feature folders
  (`chat`, `canvas`, `settings`, `pages`, `voice`, `ui`); `core` split by domain (the index re-exports
  11 domain files); `db.ts` without its migrations and row helpers (1,007 → 644 lines); `Settings.tsx`
  as one file per tab (982 → 102 lines); package metrics in `pnpm metrics`.
- v0.5.1: `stats` and `documents` packages, the library behind interfaces in `retrieval`, routes in
  `routes/`, and the before/after analysis.

**Departures from the plan, across the line**
- `retrieval.ts` (the document tools by handle) turned out to belong in `tools`, not `retrieval`: it is
  a set of tools and only needs `core`.
- A `common` package, not in the plan, holds the helpers every package needs (paths, YAML files,
  atomic writes, JSON in replies, globs).
- `kernel/feature.ts` stays in the backend: it is the wiring of every backend class.
- Tests that need backend modules (masking with the database, uploads with context assembly) stay in
  `apps/backend`; packages keep their own unit tests.
- The planned `context` package wasn't made (see v0.5.1).

**What the line taught**
- A move script that rewrites every import, run one package at a time with the full test suite
  after each, made a 20-commit restructure routine: no step broke a test for long.
- Cycles hid in small things: a home-folder constant, an atomic-write helper, a glob matcher and a
  page excerpt each sat in the wrong file. Breaking all four took new files of 5–30 lines.
- Splitting `core` by its section comments needed one check: sections that reference each other
  (models, the conversation tree and the API; usage, the meter and statistics) stay together, or the
  split creates new cycles.

### v0.5.0 itself

**New**
- No change in behaviour. The structure above; `pnpm metrics` reports packages (Ce, Ca, instability,
  abstractness, distance).

**Insights**
- Live checks after the move: tool calls through Ollama and Claude, masking (Claude saw only the
  placeholder), and every page and settings tab rendering without errors.

---

## v0.4.5 — Complexity hotspots split up

**Timestamp** 20261129 13:12 on Day 3

**New**
- No change in behaviour. The ten most complex functions are split into small steps, so they're easier
  to test and change:
  - The provider adapters (Claude Code, Anthropic, OpenAI, Codex, Vibe, Ollama, Mistral): request
    building in helpers, stream handling in a state class with one handler per event.
  - The chat's model rounds move from `ReplyTurn.rounds` into a `RoundLoop` class (`chat/roundLoop.ts`).
  - The research job runner: its dependencies in one method, the report in a `ReportRun` class.
  - The chat view: comparison, marks, scrolling and the context meter in hooks; the Tools menu and the
    branch divider in components (810 → 598 lines).
- Shared pieces replace copies: `StreamClock` (timing and speed for every adapter) and `ToolCallParts`
  (tool calls streamed in pieces, for OpenAI-compatible servers and Mistral).

**Deviations from the plan**
- The analysis also proposed splitting the server into packages and breaking three import cycles; that
  comes next, on its own branch, so file moves don't collide with these edits.

**Insights**
- Measured with a parser over all 4,579 functions: functions above complexity 50 went from 4 to 0
  (Claude Code's `run` 111 → 21, `rounds` 94 → 22, Anthropic's `chat` 78 → 18, `ChatView` 59 → 44).
- Complexity sat in a few places, not everywhere: the median function has complexity 1, and the
  hotspots were the stream handlers that grew one feature at a time.
- The work ran on a branch in its own worktree while another agent built M24 on main; the two parts
  it was editing (`reply.ts`, `ChatView`) waited until its work was committed, then the branch was
  rebased and merged without conflicts.
- Recorded-stream tests covered the adapters well enough to refactor them safely; the chat view had
  no tests, so it was checked live in the browser (star, Keep, context panel, Tools menu, comparing).

---

## v0.4.4 — Conversation mode (M24)

**Timestamp** 20261129 13:05 on Day 3

**New**
- **Talk**, next to the microphone: a hands-free spoken conversation. Speech detection in the browser
  (with an adaptive noise floor, stricter while an answer is being read) sends each turn to
  whisper.cpp, which now uses Silero VAD when its model is present.
- Answers are read a sentence at a time while they stream, with system voices or Kokoro (a local
  neural voice in the Python worker's `tts` extra).
- Talking over a running answer steers it; reading pauses until the model takes it.
- Spoken turns tell the model it is being heard, so it answers in plain spoken sentences and
  writes no documents.

**Deviations from the plan**
- Kokoro was planned as a later step; it shipped with conversation mode as an optional extra.

**Insights**
- Recorded WAV uploads clashed with ffmpeg's output file name; fixed along the way.

---

## v0.4.3 — Highlights, notes and tags (M23)

**Timestamp** 20261129 11:45 on Day 3

**New**
- Select text in any message to highlight it in one of five colours, with a note and tags; click a
  highlight to edit or remove it.
- Chats get tags and a colour (header menu, a dot in the sidebar).
- A Notes page lists highlights by tag, with export; a chat exports as Markdown with its highlights.
- Search across chats also finds notes and chat tags.

**Deviations from the plan**
- Highlights are stored as the quoted text plus which occurrence of it, not as positions in the page,
  and painted with the browser's CSS Custom Highlight API. They survive re-rendering and theme
  changes, and React's DOM is left alone.

**Insights**
- Anchoring on text rather than layout was the decision that kept highlights in place across re-renders; everything
  else followed from it.

---

## v0.4.2 — Agent workspace and orchestration (M22)

**Timestamp** 20261128 23:35 on Day 2

**New**
- Agent mode for any model that calls tools, not only Claude Code, Codex and Vibe: list, read and
  search files freely; write, edit and run commands after asking; up to 40 rounds.
- Guardrails in config.yaml: allowed folders, command deny and allow lists (sudo, `rm -rf /` and
  piping into `sh` blocked by default), host lists, and a budget per answer (tokens, minutes, dollars).
  They apply to myllama's tools and, through a hook, to Claude Code's own.
- `delegate_each`: the same task once per item (files, documents), each in its own context, three
  at a time.
- Workflows: YAML files of steps (a tool call or a prompt), run with `/workflow name key=value`, each
  step a row and the run recorded with the answer.
- The workspace pane: the folder's files, the agent's commands with their output, and a box for your
  own commands. `/goal` makes the model work until a goal is met or its budget runs out.

**Deviations from the plan**
- Workflows are plain YAML with templated steps, not a visual editor; the "draw it" part of the plan
  is left for later.
- Sub-agents run on the chat's model and masking; there is no separate cheaper worker model yet.

**Insights**
- Tested live: a guardrail stopped Claude reading `~/Documents`; sub-agents summarized 50 files in
  218 s and found the highest fee; a workflow produced the same trace twice; a goal wrote a correct
  sorted summary file.
- Symlinked roots broke paths for new files in new folders; path checks now resolve through links
  and the nearest existing parent.

---

## v0.4.1 — Context engine (M21), with rules and API tools (M18)

**Timestamp** 20261128 19:01 on Day 2

**New**
- **Rules** (M18) in `rules.yaml` (global, per project, per skill) fire before a send, around every
  tool call and after an answer. They can block, ask, rewrite, add a note or run a command, and every
  firing shows in the answer. Settings → Rules lists rules, problems and recent firings.
- **Tools from APIs** (M18): an OpenAPI 3 spec becomes one tool per chosen operation, with its key in
  the Keychain; reading calls run, others ask.
- **Kept rules and messages:** `rule:` lines and messages marked Keep are carried word for word
  through every later summary.
- **Summary preferences per project:** what to keep, how long, which model.
- **Documents by handle:** in lazy or hybrid mode the model gets a list of documents and reads
  outlines, sections or pages as it needs them, within a reading budget (20,000 tokens by default).
- **Scratch store** per chat for fetched pages and notes; a **retrieval trace** under each answer;
  **sub-chats** (`delegate`) with their own context.
- A Context section in project settings.

**Deviations from the plan**
- M18 came before M21, as planned after M20, and shipped in the same version rather than its own.
- Rules live in `rules.yaml`, not `hooks.yaml`, and a skill's rules in a file in its folder rather
  than its front matter.
- The trace is a list per answer, not yet the graph view the plan describes.

**Insights**
- A 504-file deal room was answered from 4 searches within the 20k budget, with all six
  change-of-control clauses right: fetching on demand beat pinning by a wide margin.
- A rule survived three compactions word for word; this was the most common silent failure before.
- A local model could hand reading to a sub-chat, so context isolation isn't only for large models.

---

## v0.4.0 — Modular core (M20)

**Timestamp** 20261128 18:27 on Day 2

### The v0.4 line

v0.4 turns myllama from a growing list of features into a structure later work plugs into, and
then uses that structure for the three biggest pieces since the first release: rules (M18), a
context engine (M21) and agents (M22), plus annotations (M23).

**Why now.** By v0.3, `index.ts` wired 20-odd features by hand, and every idea on the roadmap
(context policies, guardrails, sub-agents, deal-room templates) needed to step into the same three
places: before a request is sent, around tool calls, and when the context is put together. Without
a common way in, each would have been wired by hand again.

**The decision.** Three options were weighed: separate services, a code-plugin system, and a
modular monolith. Separate services would add network hops and split state over one SQLite file
for a single user on one machine. A plugin system would need a stable API and isolation for
third-party code. The modular monolith keeps one process and one database, gives each feature a
contract (routes, tools, hooks, services, config, migrations), and leaves outside extensions to
open interfaces: MCP, OpenAPI tools (M18) and skills.

**What the line delivers**
- v0.4.0: the kernel, 17 features, the hook bus, Services in Settings.
- v0.4.1: rules on every chat turn and tools from OpenAPI specs (M18); the context engine (M21):
  kept rules, summary preferences, documents by handle, a reading budget, a scratch store, the
  retrieval trace and sub-chats.
- v0.4.2: agent mode for any tool-calling model, guardrails, sub-agents over many items, workflows,
  the workspace pane and goals (M22).
- v0.4.3: highlights, notes and tags (M23).

**Departures from the plan, across the line**
- M18 was moved ahead of M21 so its hooks could be the bus everything else used.
- The planned frontend slots for features are only partly done; most UI still lives in shared
  components.
- Visual pieces of the plan (a graph view of the retrieval trace, a workflow editor) were replaced
  by lists and YAML first.

**What the line taught**
- Structure paid off at once: rules, guardrails, masking and memory all landed on the same hooks,
  and M21 and M22 shared the sub-chat machinery instead of building it twice.
- Fetching on demand beats pinning for large collections: the 504-file deal room was answered from
  4 searches inside a 20k-token budget, with all six change-of-control clauses right.
- Rules that survive summaries fix the most common silent failure of long chats.
- Live tests with real folders (symlinked roots, `~/Documents`) found path bugs that unit tests
  with temporary folders did not.

### v0.4.0 itself

**New**
- The server builds a kernel and loads 17 features, each adding its own routes, tools, hooks and
  services. Optional features (memory, privacy, voice, stars, chat search) can be turned off.
- One hook bus: masking answers the privacy hooks, memory adds to the context, the library registers
  its tool; the chat calls before and after every tool, after the answer and before compaction.
- Settings → Services shows the Python worker, MCP servers, whisper.cpp, Ollama and the agent CLIs,
  with restart for the ones myllama starts.
- Planning: the modular-monolith structure (ARCH.md §2) and milestones M20–M27; DESIGN.md moved
  to `docs/`; the README and User Guide got a roadmap.

**Deviations from the plan**
- None in behaviour, as intended. The frontend slots for features are only partly in place.

**Insights**
- Moving code exposed a race in restarting the worker that could leave the old process running.
- Choosing a modular monolith over separate services or a code-plugin system kept one process and one
  database while giving every later milestone a place to plug in.

---

## v0.3.1 — Name detection with GLiNER

**Timestamp** 20261128 17:39 on Day 2

**New**
- GLiNER installed and tested live as the name-detection engine: about 50 ms per message.
- Confidence cut-offs per kind of name: people from 0.3, places from 0.5, organizations from 0.7.
- Titles come off names ("Herr Okonkwo" → "Okonkwo", "Firma Kesselring Bau" → "Kesselring Bau").

**Deviations from the plan**
- The plan had one threshold; the tests showed each kind of name needs its own.

**Insights**
- "Ada" in a sentence that also gave instructions scored 0.35; "Schule" scored 0.63 as an
  organization. Nothing else on the test texts scored below 0.5, so a low bar for people and a high
  one for organizations cost nothing.
- On eleven test texts, GLiNER and llama3.1:8b found the same names; both missed the one-word
  company "Ostwerk". The list stays the guarantee.

---

## v0.3.0 — Name detection (M13), memory, search, compare, voice

**Timestamp** 20261128 17:32 on Day 2

### The v0.3 line

v0.3 closes the main weakness of masking (names had to be listed in advance) and adds the
everyday features users of other chat apps expect: memory, search across chats, comparing models
and voice.

**Name detection, end to end.** Every online call already went through one masking wrapper, so
detection was added there: before a request leaves, the new parts of it are searched for names on
this computer. Two engines were built: a local model through Ollama (no download) and GLiNER, a
small model made for finding names, in the Python worker (an optional extra of about 1 GB). Names
found get lasting placeholders stored next to the identifiers masked by pattern, so a name reads
the same in every chat. A notice in the chat lists what was masked, and Settings → Privacy keeps
the full list with a switch for each.

**What the line delivers**
- v0.3.0: name detection with the local-model engine; memory; search across chats; side-by-side
  comparison; dictation and read-aloud; the M13–M19 plan.
- v0.3.1: GLiNER tested live, per-kind thresholds, titles removed from names.

**Departures from the plan**
- The plan named GLiNER as the engine; the local-model engine came first because it needed no
  download, and stays as the fallback.
- The default local model became the smallest of 7–15B parameters after the smallest model failed.
- Voice was split: dictation and read-aloud now, hands-free conversation later (M24).

**What the line taught**
- Small chat models are poor name finders: they take capitalized nouns for names and follow
  instructions hidden in the text. A dedicated model (GLiNER) is 20–70× faster and can't be talked
  into anything.
- Every heuristic needed a live test to tune: thresholds per kind of name, dropping name parts,
  taking titles off. Unit tests only pinned the behaviour afterwards.
- Detection lowers the risk but misses some names (both engines missed "Ostwerk"); the docs say
  the list is the guarantee.

### v0.3.0 itself

**New**
- **Name detection for masking** (M13): in chats that mask names, text going to an online model is
  searched for names not on the list, on this computer, by GLiNER or a local model. Each name gets a
  lasting placeholder; a notice lists them with Add to list and Don't mask; Settings → Privacy shows
  them all. Listed names also match with a genitive s ("Annas").
- **Memory** across chats (`memory.md`, per project too), saved by a `remember` tool or `/remember`.
- **Search across chats** with highlighted snippets that jump to the message (⌘⇧F).
- **Compare models side by side:** up to two more models answer the same message in columns;
  "Continue with this" picks the one the chat goes on from.
- **Voice:** dictation transcribed by whisper.cpp on this computer; answers read aloud by local voices
  in the answer's language.
- Planning: milestones M13–M19 in DESIGN.md.

**Deviations from the plan**
- Name detection runs inside the masking wrapper before every online call, so chats, research,
  compaction and citation checks all get it without separate wiring.
- The default local model is the smallest of 7–15 billion parameters, not the smallest overall.
- Read-aloud uses the browser's voices; neural voices (Kokoro) are left for later.

**Insights**
- llama3.2 3B took capitalized German nouns ("Gestern", "Rückruf") for names and followed
  instructions inside the text; llama3.1 8B got every test text right in 0.5–2 s. Framing the text as
  data, with the reply format after it, fixed the instruction problem.
- Name parts returned as aliases ("Vogt", "Bau") re-masked a company the user had turned off; parts
  of known names are now skipped.
- Headless Chrome's fake microphone produced silence, so dictation was tested by feeding a recorded
  sentence through the same recording path in the page.
- The automatic voice first picked "Albert", a macOS novelty voice; those are now excluded.
- The new microphone pushed the send button out of a narrow composer; the toolbar now wraps.

---

## v0.2.6 — Privacy, Mistral, refactor and the guide after M12

**Timestamp** 20261128 10:10 on Day 2

**New**
- **Privacy masking:** names from a list and identifiers found by pattern (emails, phone numbers,
  IBANs, cards) become stable placeholders for online models and are restored in answers; separate
  switches for names and identifiers, per chat and per project.
- **Mistral:** the API and the Vibe subscription, with myllama's tools over Vibe's agent socket.
- **Queue or steer** a running answer; messages taken mid-answer show inline.
- Star answers and a Starred page; the library on or off per chat and project; each answer records
  its model and parameters.
- Projects open on their chats, with settings on their own page.
- Skills are myllama's own by default; Claude Code's are imported on purpose.
- Codex gets myllama's tools through a loopback MCP endpoint.
- The User Guide with screenshots (`docs/user-guide.md`).
- A refactor: the 983-line chat module split into `chat/`, the chat view from 1,165 to 564 lines.

**Deviations from the plan**
- The behaviour policy (§5.6) was not built as a router: the composer's switches decide what an
  answer may draw on, and each answer records them.
- Mistral was built without a key, against its SDK's types and Vibe's docs, and tested with fakes.

**Insights**
- The context meter showed ~35k tokens as "system prompt" in agent chats: Claude Code's own prompt
  and tools. Showing them apart, and giving the agent only its core tools, cut the first call from
  35.2k to 9.0k tokens.
- Claude Code's skills carried coding tooling into every chat; importing on purpose fixed that.
- Taking screenshots for the guide found four UI bugs no test had caught: a fading popover, text
  glued together after a search, Markdown in excerpts, and unclear Tools wording.
- A steered continuation wrote a duplicate document; the steering note now names the documents
  already written.

---

## v0.2.5 — Deep research as background jobs (M12)

**Timestamp** 20261128 04:27 on Day 2

**New**
- Research runs as a job keyed by its answer: closing the tab doesn't stop it; Stop and Resume work;
  checkpoints after the plan and each sub-question; jobs left running resume at startup.
- Cost and time budgets; optional plan review before the run.
- The report streams into a canvas document; the chat keeps the short answer.

**Deviations from the plan**
- Research runs on the chat's model; a separate cheaper worker model isn't built.

**Insights**
- Verified live: completion after a disconnect, auto-resume after a server restart, and a resumed
  run writing a new version of the report.

---

## v0.2.4 — Claude Code and Codex, with agent mode (M11)

**Timestamp** 20261128 04:14 on Day 2

**New**
- Claude Code (subscription) gets myllama's tools as an in-process MCP server, with the same approval
  rows as other models. Agent mode per chat in a chosen folder, with diffs and commands approved in
  the answer.
- Codex (ChatGPT plan): chat mode in a read-only sandbox, agent mode with workspace writes.

**Deviations from the plan**
- Codex threads can't fork, so a retry, edit or branch starts a new thread from the transcript.
- Codex has no per-command approval hook; its sandbox is the limit.

**Insights**
- Each answer as its own Claude Code session, forked from the previous one, makes follow-ups,
  edits, retries and branches resume exactly the right history.

---

## v0.2.3 — Skills and MCP (M10)

**Timestamp** 20261128 03:47 on Day 2

**New**
- Skills in the Claude Code format: only a one-line index in the context; `load_skill` and
  `read_skill_file` for tool models, a text protocol for models without tools; `/skill name`.
- An MCP client (stdio and streamable HTTP) with per-server switches and per-tool approval.

**Deviations from the plan**
- Models without tools load skills by replying `LOAD_SKILL: name`, which the loop answers; this
  wasn't in the plan and made skills work on the Claude subscription.

**Insights**
- An existing skill (spec-gist) worked unchanged on a local model and on Claude.

---

## v0.2.2 — Library search with page citations (M9)

**Timestamp** 20261128 03:19 on Day 2

**New**
- Folders read in place and watched; chunks by page and heading; FTS5 plus sqlite-vec with a local
  embedding model; hybrid ranking; citations as "file.pdf, p. 3" opening at the page.
- One Tools menu for web search, library and calculator.

**Deviations from the plan**
- The index lives in the main database; Node's recursive `fs.watch` replaced chokidar; there's no
  reranker.

**Insights**
- Never splitting chunks across pages is what makes page citations exact.

---

## v0.2.1 — Files, extraction and tools (M8)

**Timestamp** 20261128 01:41 on Day 2

**New**
- Attachments (stored once by content), an optional Python worker for PDF tables, Office files and
  OCR, images to models that can see.
- A server-side tool loop for Ollama, Anthropic and OpenAI, with web search, fetch, attachment paging
  and a calculator; per-tool approval.

**Deviations from the plan**
- The search backends are SearXNG, Brave, Tavily, DuckDuckGo and Wikipedia (no Exa or Ollama search).

**Insights**
- The calculator is a parser, not `eval`, and keeps 15 significant digits (no 83815118.00000001).

---

## v0.2.0 — Ollama model management (M7)

**Timestamp** 20261128 01:08 on Day 2

### The v0.2 line

v0.2 is the largest line: it turns a chat client into a working environment. It adds files and a
tool runtime (M8), a searchable library with page citations (M9), skills and MCP (M10), Claude Code
and Codex with agent mode (M11), and deep research as background jobs (M12). After M12 it gained
privacy masking, Mistral, queue and steer, stars, the project page split, a refactor and the User
Guide.

**What the line delivers**
- v0.2.0: Ollama model management.
- v0.2.1: attachments, the Python extraction worker, images, the tool loop.
- v0.2.2: the library with hybrid search and page citations; one Tools menu.
- v0.2.3: skills and an MCP client.
- v0.2.4: Claude Code and Codex providers with agent mode.
- v0.2.5: resumable deep research with budgets; reports in the canvas.
- v0.2.6: privacy masking, Mistral, queue and steer, stars, the refactor, the User Guide.

**Departures from the plan**
- The behaviour-policy router (§5.6) was not built: the composer's switches decide, and each answer
  records what it drew on.
- The planned `tools`, `context`, `rag` and `documents` packages stayed inside the server; nothing
  else needed them.
- Codex can't fork threads or ask before commands, so it re-starts from the transcript and relies on
  its sandbox.
- Mistral was built without a key and tested only with fakes.

**What the line taught**
- Subscriptions are first-class providers when each answer is its own resumable session; that
  single choice made edit, retry and branch work on Claude Code.
- One tool runner for every provider (including Claude Code through an in-process MCP server, and
  Codex through a loopback endpoint) kept approvals and rows identical everywhere.
- The context meter must show the provider's own overhead apart: Claude Code's prompt and tools were
  35k tokens of every agent call until trimmed to 9k.
- Screenshots for documentation are a test: four UI bugs surfaced that no automated test had caught.

### v0.2.0 itself

**New**
- Settings → Local models: running models, pull with progress, load, unload, duplicate, rename,
  create a variant, delete.

**Deviations from the plan**
- Ollama 0.40 accepts only a structured create request, so the variant editor's Modelfile is parsed
  on the server. No library search (Ollama has no public API for it); push isn't built.

**Insights**
- Pulls as server-side jobs survive leaving the page, which mattered for multi-gigabyte models.

---

## v0.1.2 — Token statistics, cost and budgets (M6)

**Timestamp** 20261128 01:01 on Day 2

**New**
- Costs per call at Claude API list prices or your own; a Stats page and a per-chat Stats tab; daily
  and monthly budgets with a warning before a send that would exceed one.

**Insights**
- Storing the price with each call (not computing it later) keeps old totals right when prices change.

---

## v0.1.1 — Canvas and project documents (M5)

**Timestamp** 20261128 00:29 on Day 2

**New**
- Documents next to the chat with versions tied to the chat's branches, diff, restore, selection
  actions and export; project documents pinned, mentioned or off.
- SVG, math and Graphviz blocks rendered safely.

**Deviations from the plan**
- No tool runtime existed yet, so models write documents with tags (`<document>`, `<edit>`) parsed
  from the stream; this stayed, as it works for every model.
- Project documents have pinned / manual / off; "indexed" was left to the library.

---

## v0.1.0 — Editor, projects, context meter, compaction (M4)

**Timestamp** 20261127 23:48 on Day 1

### The v0.1 line

v0.1 adds what turns single chats into ongoing work: an editor, projects with modular prompts, a
context meter and compaction (M4), a canvas for documents and project documents (M5), and an
account of tokens and cost with budgets (M6).

**What the line delivers**
- v0.1.0: the Markdown editor, projects, the context assembler and meter, compaction.
- v0.1.1: the canvas with versions tied to branches; project documents; safe SVG, math and Graphviz.
- v0.1.2: costs, the Stats page, budgets.

**Departures from the plan**
- No local tokenizers: estimates come from reported usage plus growth, calibrated per model.
- The canvas uses tags in the text instead of tools, because the tool runtime came later (M8); the
  tags proved simpler and work for every model, so they stayed.

**What the line taught**
- Building the request and the meter with one function means the meter can't drift from what is
  sent.
- Tying document versions to the chat's tree keeps the canvas consistent across edits, retries and
  branches.
- Storing the price with each call keeps history right when prices change.

### v0.1.0 itself

**New**
- A CodeMirror Markdown editor with autosave, conflict handling and versions.
- Projects with ordered prompt modules; a chat-level system prompt.
- One function builds both the request and the context meter; manual and automatic compaction.

**Deviations from the plan**
- No local tokenizers: estimates are the last reported input plus heuristic growth, scaled per model.

**Insights**
- Measured accuracy: within 2% from the third turn, 10–15% on a chat's first send.
- Summaries hang off the last summarized message, so nothing is deleted and branches stay intact.

---

## v0.0.3 — Anthropic, OpenAI, Claude subscription, web search, research, citations (M3)

**Timestamp** 20261127 23:18 on Day 1

**New**
- Anthropic and OpenAI providers with effort control; settings and secrets.
- The Claude subscription through Claude Code, never falling back to API billing.
- Web search (SearXNG first) and the providers' own search; a first deep research; citation checks.

**Deviations from the plan**
- Web search, the Claude subscription and research came forward from later milestones.

**Insights**
- Live research runs found more sources than the 40-source budget and cited the dropped ones;
  every cited source now keeps its number.
- "$5 per month" was typeset as math; dollar amounts are now treated as currency.

---

## v0.0.2 — Message tree (M2)

**Timestamp** 20261127 20:34 on Day 1

**New**
- Edit, retry (also with another model), branch, and ‹ n/m › versions.

**Insights**
- Branches share their ancestor messages, so a branch costs nothing to keep.

---

## v0.0.1 — Local chat (M1)

**Timestamp** 20261127 20:34 on Day 1

**New**
- Streaming chat with Ollama, thinking, a model picker (⌘K) and saved history.
- Markdown that survives streaming: code, math, tables, Mermaid.
- A usage record per reply from day one; the server only answers on loopback.

**Insights**
- Recording usage from the first milestone made the later cost and context work possible without
  backfilling.
