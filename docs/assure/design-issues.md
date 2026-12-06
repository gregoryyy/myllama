# Design issues

Design debt that built up between v0.5 and v0.9, as found in a review of the code and the running app
in December 2026. Each issue says where it is, what it costs, and what would fix it. The numbers were
measured on branch `claude/high-priority-fixes` at `d4bc11f`; [static-analysis.md](../static-analysis.md)
has the code metrics.

Most of the issues share one cause. Features were added one at a time, and each one brought its own
copy of something that should have been shared: its own model call, its own request check, its own
page layout, its own helper. The parts are clean one by one; the duplication is between them.

## Fixed on this branch

| Issue | What was done | Commit |
|---|---|---|
| About 14 places called models themselves; masking, budgets and usage were applied unevenly (templates recorded no usage; research neither recorded usage nor checked budgets) | `ctx.models.ask()` and `stream()` in extension-api, built on `apps/backend/src/modelCalls.ts`; every call outside a chat's reply goes through it | `707f252` |
| The code metrics left out the extensions, a third of the code; static-analysis.md was last measured at v0.5.1 | `metrics.mjs` measures `extensions/*/server` and `web`; one import cycle in agent-memory removed; numbers for v0.9 added | `f03d674` |
| Stopping a shell, rule or sandbox command left its child processes running on Linux | commands run in their own process group and are stopped as a group (`common/processGroup.ts`) | `f03d674` |
| Two tests passed only on the developer's Mac | the voice test accepts a missing whisper or ffmpeg; the rules test passed once the process-group bug was fixed | `f03d674` |
| No linter, formatter or CI; 18 comments switched off a lint rule that nothing ran | Biome lint and format in `just check`; `.github/workflows/check.yml` | `e637f8b`, `c5b8d35`, `d4bc11f` |
| D11 | Enter on an empty composer no longer sends the proposed message (Tab puts it in the box); chat titles lose their Markdown | `2dfa12e` |
| D12 | one version in `package.json`, checked by the release recipe; the sign-in link's minutes in one constant; unused dependencies removed; Node 24 in `engines` and `.nvmrc`; a sign-out on every 401, also from extensions; milestone tests named after what they test | `2dfa12e` |
| D8 | the 16 hook dependency lists reviewed: all were intended, each now says why | `16fdbbf` |
| D9 | one `globToRegExp`, `expandHome`, `writeAtomic` and `formatUsd`, with tests | `16fdbbf` |
| D1 | API learning moved to the `apis` extension; the voice, starred and API types to their extensions; the notes extension keeps its highlights and adds them to chat search through a `chat_search` hook | `0a0d25c`, `fbafbae` |
| D5 | every package lists its exports (no `"./*"`); lint fails on warnings | `0a0d25c` |
| D2 | `migrate(db, name, steps)` in extension-api: numbered steps per extension, each in a transaction; used by every extension with tables | `fbafbae` |
| D3 | request bodies read with zod through one `parse()`; the app answers an `HttpError` as `{ error }` | `1c69831` |
| D6 | a chat's reply, its sub-chats and workflow steps go through `modelCalls`, with `budget: false` so a chat only warns | `cb19a0d` |
| D4 | the knowledge graph's routes in route files by area; `Library` split into scanning, indexing and searching; `context.ts` into assembly, attachments and budgeting | `8ac3921`, `fc65902`, `d576219` |
| D7 | a chat context for what a message can do; `Message.tsx` split into the answer, your message, the reply details and the shared buttons | `50e9c9a` |
| D10 | `PageLayout` in `@myllama/ui` on every page; Settings as a grouped list; styled selects and file picker on the knowledge graph page; tool names and raw connection errors replaced by plain text | `39ddef1` |

### What is left

- The research and assistant types (`ResearchState`, `AssistantReport`) stay in `core/src/chat.ts`:
  they are kinds of message part, which the core stores and the chat shows. GAPS.md G31 lists the
  options.
- `agent-memory/server/store.ts` (822 lines) stays whole: its reads and writes share about ten
  private helpers over one schema. See `docs/static-analysis.md`.
- The frontend's hooks have no tests; D7 was checked in the browser.

## The issues as found

All twelve are fixed on this branch (above). The descriptions are kept as they were found, ordered
by what they cost then. Effort is a rough size: S is under a day, M a few days, L a week or more.

### D1 Extension code in the core packages

The extension API is meant to be the only line between the core and the extensions, but parts of
five extensions sit on the core side of it:

- `packages/core/src/chat.ts` (954 lines, the second largest file) holds the types of voice
  (`VoiceStatus`, `KokoroVoice`), research (`ResearchState`, `ResearchStep`, `ResearchLimits`),
  starred answers, API learning (`ApiInfo`, `ApiLearned`) and the assistant (`AssistantReport`).
- `packages/store/src/db.ts` searches the notes extension's annotations (`annotations_fts`).
- `packages/agents/src/apis.ts` (658 lines) is used only by the `apis` extension.

**Cost:** a change to one extension touches core packages that every other part depends on, and an
extension can't be removed without editing the core. **Fix:** move each set of types and code into
its extension; let the notes extension add its results to search through a hook. **Effort:** M.

### D2 Extension tables without migrations

The core database has numbered migrations (`store/src/migrations.ts`, `PRAGMA user_version`).
Extensions change their tables by checking `PRAGMA table_info` and running `ALTER TABLE` when a
column is missing (`knowledge-graph/server/store.ts`). This works for added columns and nothing else:
no renames, no data moves, no record of which version a database is at. **Fix:** give the extension
context a migration list per extension, stored in a table keyed by extension id. **Effort:** M.

### D3 Request bodies cast instead of checked

Extensions check request bodies with zod. In `apps/backend/src`, 34 reads of `c.req.json()` cast the
result to a type and 4 check it with a schema. A cast body with the wrong shape fails somewhere later,
with an error that doesn't name the field. **Fix:** a `readBody(c, schema)` helper that answers 400
with the zod message, then the 34 sites one route file at a time. **Effort:** M.

### D4 Large files that do several jobs

| File | Lines | Jobs in it |
|---|---|---|
| `extensions/knowledge-graph/server/index.ts` | 999 | 33 routes defined inline, plus setup |
| `apps/backend/src/context.ts` | 916 | context building, token budgeting, attachments; static-analysis.md suggested a split at 784 lines |
| `extensions/agent-memory/server/store.ts` | 821 | storage, search and the graph |
| `apps/frontend/src/components/chat/Message.tsx` | 806 | 12 components |
| `packages/retrieval/src/library.ts` | 730 | the `Library` class scans, indexes and searches |

None is above the complexity limit, but each is where most changes to its feature land, so these
files collect merge conflicts and unrelated edits. **Fix:** split the knowledge graph's routes into
route files as `apps/backend/src/routes` does; split `Library` into scanner, indexer and searcher.
**Effort:** M each.

### D5 Package boundaries that don't hold

- 13 of 17 packages export `"./*"` in package.json, so any file in them can be imported from outside
  and every file is public API.
- Each extension has one tsconfig for both `server/` and `web/`, so server code can use DOM types and
  web code can use Node types without a type error. The import-boundary test catches imports between
  packages, not this.

**Fix:** list the exports each package means to offer; give `server/` and `web/` their own tsconfig
with `lib` and `types` set for each side. **Effort:** S for the tsconfigs, M for the exports.

### D6 Two paths to a model

The chat's own reply (`chat/reply.ts`, `chat/roundLoop.ts`) still masks, counts usage and checks
budgets itself, in its own code. Everything else now goes through `modelCalls`. The difference is
deliberate in one point: a chat warns when a budget is used up, background work stops. The rest is
duplication, and a rule added to one path has to be added to the other by hand. **Fix:** build the
reply on `modelCalls.stream()` with a "warn, don't block" budget option. **Effort:** M; the reply
path has the most tests, which helps.

### D7 State passed down through props

The frontend has 6 React contexts, none for the chat. Conversation state, the model list and actions
go from `ChatView` through `Message` into the parts of a message as props. Adding one thing a message
needs means changing every component on the way. **Fix:** a chat context for the current
conversation and its actions. **Effort:** M.

### D8 Hook dependency lists not reviewed

The linter now checks the dependency lists of React hooks. 16 hooks predate it and are marked
`biome-ignore … predates the linter; not reviewed yet`: 7 in `apps/frontend/src/components` (5 of
them in `chat/`), 2 in `apps/frontend/src/hooks`, and 7 in extensions (voice 3, knowledge graph 2,
notebook 1, notes 1). Each is either a missing dependency (a stale value, a real bug) or an
intended one (needs a reason in the comment). **Fix:** review them; `grep -rn "not reviewed yet"`
lists them. **Effort:** S.

### D9 Duplicate helpers that drift apart

| Helper | Copies | How they differ |
|---|---|---|
| `globToRegExp` | `retrieval/src/library.ts`, `knowledge-graph/server/basis.ts` | separate implementations of the same rules |
| `expandHome` | `retrieval/src/library.ts`, `backend/src/mcp.ts` | the first also makes a relative path absolute, the second leaves it relative |
| atomic write | `common/src/atomicWrite.ts`, `backend/src/secrets.ts`, `backend/src/config.ts` | the last two write their own temp file and rename |
| dollar format | `StatsPage.tsx`, `Message.tsx`, `ConversationStatsView.tsx`, `research/web/ResearchCard.tsx` | a cost of zero shows as "–", "$0" or "$0.0000" |

**Fix:** one copy each in `@myllama/common` (and `@myllama/ui` for the dollar format). **Effort:** S.

### D10 UI without shared page parts

- Pages set their own width: `max-w-3xl` on 5 pages, `max-w-4xl` on 4, `max-w-6xl` on 2, full width
  on Stats. Heading sizes and icons differ between pages; Memory graph and Templates use the same icon.
- The knowledge graph page uses the browser's own select and file controls.
- Settings has 11 tabs in one row; on a 1440-pixel window the last ones are cut off, with nothing
  showing that the row scrolls. "Models" and "Local models" (which is Ollama) sit side by side.
- Page descriptions name tools and backends (`graph_search`, `set_attr`, "Backend: sqlite"), and some
  errors show the raw text (`fetch failed (connect ECONNREFUSED …)`).

**Fix:** a `PageLayout` component (width, heading, icon, description) in `@myllama/ui`, used by every
page and extension page; Settings as a vertical list in groups. **Effort:** M.

### D11 Two composer and title bugs from the same review

These are bugs rather than design debt, but they came from the same review and are still open:

- Pressing Enter in an empty composer sends the model's guess at your next message, which looks like
  placeholder text (`Composer.tsx`).
- Chat titles keep markdown (`**`, `#`, backticks) that small local models add: `oneLine()` in
  `features/helper.ts` strips quotes only.

**Effort:** S together.

### D12 Smaller inconsistencies

- `VERSION = "0.1.0"` is hard-coded in `apps/backend/src/index.ts`; the releases are at v0.9.
- The sign-in link's lifetime: `launchToken.link()` defaults to 2 minutes, the startup log passes 10
  and says 10. One constant would do.
- `apps/backend/package.json` lists `mammoth`, `pdfjs-dist` and `sqlite-vec`, which its own code
  doesn't import.
- No `engines` field or `.nvmrc`. The README asks for Node 24; the tests also pass on Node 22.
- `api.uploadFiles` uses plain `fetch`, so a 401 there doesn't lead to the sign-in screen as other
  requests do.
- 13 test files are named after milestones (`m16.test.ts`) rather than what they test.

**Effort:** S together.

## Suggested order

1. D11 and D12: small, and users or contributors meet them first.
2. D8 and D9: small, and each removes a source of real bugs.
3. D1 and D5: they decide whether the extension boundary holds as more extensions arrive.
4. D3 and D2: correctness of what comes in over HTTP and what stays in the database.
5. D6, D4, D7 and D10: larger refactors; best done when a feature already touches the file.

## How this was found

- The app was run on a test instance with a mock OpenAI-compatible model: first launch, a provider,
  a chat, every page, dark mode, a phone-width window.
- The code was read package by package; counts come from grep and `just metrics` on the commit named
  above.
- Not checked: performance under load, the Python worker, and the optional extensions in use.
