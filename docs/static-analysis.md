# Static analysis

Static metrics of the codebase, measured by `just metrics` (`utils/sca/metrics.mjs`). Most of this
page compares **v0.4.4** (the last version before any structural work) with **v0.5.1** (after the
hotspot refactor in v0.4.5 and the package structure in v0.5.0 and v0.5.1); [v0.9 with the
extensions](#v09-with-the-extensions) has the state since the extensions are measured too. The script
parses every source file under `apps/<app>/src`, `packages/<package>/src` and the extensions'
`server/` and `web/` folders (tests excluded) with the TypeScript parser that Vite already brings.
Until v0.9.0 it left the extensions out, about a third of the code. `just metrics --json` prints the raw numbers; `METRICS_ROOT=<checkout>` measures
another checkout, such as an older version in a worktree. `utils/sca/metrics.test.ts` runs with the
other tests and keeps the limits below.

## What is measured

| Metric | Meaning |
|---|---|
| Complexity | McCabe's cyclomatic complexity per function: 1, plus one for each `if`, ternary, loop, `catch`, `case` and `&&` / `\|\|` / `??`. Nested functions count on their own. Above about 20 a function gets hard to test; above 50 it's hard to change safely. |
| Lines, nesting | Lines per function and file; the deepest nesting of `if`, loops, `switch` and `try` in a function. |
| Fan-in / fan-out | How many files import a file, and how many it imports (relative and `@myllama/…` imports). |
| **Propagation cost** | For each file, the share of all lines it depends on, directly or through other files, averaged over all files. Weighted by lines, so splitting a file doesn't count its code twice. Lower means a change reaches less code. |
| Import cycles | Groups of files that import each other, directly or through others, across packages too. |
| **Ce** (efferent coupling) | How many workspace packages a package uses. |
| **Ca** (afferent coupling) | How many workspace packages use it. |
| **I** (instability) | Ce / (Ca + Ce): 0 means everything depends on it and it depends on nothing (hard to change), 1 the reverse. |
| **A** (abstractness) | Exported types and interfaces / all exports. |
| **D** (distance from the main sequence) | \|A + I − 1\|: 0 is the ideal balance (stable packages abstract, unstable ones concrete). Near 1 with I ≈ 0 is the "zone of pain": concrete and depended on. |
| **Internal ratio** | A package's file-level imports that stay inside it / all its file-level imports. 1.0: it only uses itself; below 0.5 it uses other packages more than itself. Unlike Ce it counts imports, not packages. |
| **Cohesion H** | Martin's relational cohesion: (internal imports + 1) / files. 1.5–4 is usual for a module whose files work together; below 1 its files barely use each other. |
| **Modularity Q** | Newman's modularity of the whole split: the share of imports inside packages minus what a random split of the same sizes would give. Above about 0.3 the split follows real structure. It suits clusters that keep to themselves, not layers: a library imported by many files counts against it. `modularity()` takes any grouping. |
| **Layer L** | 0 for a package that uses no other, else one more than the highest layer it uses. Without cycles every import between packages points down a layer. |
| **Parts P** | Groups of a package's files connected by imports among themselves. 1 is a module; more is a bundle of files that share a folder but not code. A barrel `index.ts` that re-exports everything joins its files into one part. |
| **Entry files E / importers** | How many of a package's files are imported from outside it, and by how many files. A package used through few entry files has a narrow surface, however many files use it. |

Ce, Ca, I, A, D and H are Robert C. Martin's package metrics; here they treat `apps/backend` and `apps/frontend` as packages too.

## Limits enforced by the tests

- **No function above complexity 50.** There were four at v0.4.4; the highest now is 50
  (`runResearch`).
- **No import cycles.** There were four at v0.4.4; there are none now, and the test allows none.

Both limits cover the extensions since v0.9.0. Measuring them found one cycle, between agent
memory's store and its backend interface (types only); their shared types moved to
`agent-memory/server/types.ts`.

## v0.4.4 → v0.5.1

Only the rows a step changed. The size of the code barely moved (37,614 → 38,260 lines, 4,493 → 4,579
functions), and neither did complexity apart from the hotspots; the most complex functions are listed below.

| Measure | v0.4.4 | v0.4.5 | v0.5.1 |
|---|---|---|---|
| Highest complexity | **111** | 49 | 49 |
| Functions above 50 | **4** | 0 | 0 |
| **Import cycles** | **4** | 4 | **0** |
| **Propagation cost** | 12.0% | 11.9% | **10.1%** |
| Lines a file depends on, mean / widest | 4,527 / 21,360 | 4,528 / 21,725 | 3,854 / 21,822 |
| Largest folder | `apps/server/src`, 61 files | the same | `apps/frontend/src/components/chat`, 26 files |
| Largest file | `core/src/index.ts`, 1,496 lines | the same | `backend/src/context.ts`, 784 lines |
| Workspace packages (excluding the apps) | 5 | 5 | **15** |
| Server app | 85 files, 16,600 lines | 86 files, 16,833 lines | 55 files, 9,301 lines |
| Package dependency edges | 10 | 10 | 41 |
| Imports inside their package | 81% | 81% | **63%** |
| … on the server side (server app and its packages) | 81% | 82% | **49%** |
| **Modularity Q** | 0.44 | 0.44 | **0.37** |

The two steps did different things:

- **v0.4.5 rewrote the hotspots.** The four functions above 50 were split: `claudeCode` `run`
  (111, 262 lines, nesting 10), `reply.ts` `rounds` (94), the Anthropic `chat` (78) and `ChatView`
  (59, 746 lines). The highest complexity fell from 111 to 49, and functions nested 6 deep or more from
14 to 8.
  The structure stayed as it was.
- **v0.5.0 and v0.5.1 moved code without rewriting it.** Complexity didn't change; what changed is
  where code lives and how it depends on itself. The server's parts became ten packages with
  declared, acyclic dependencies; the frontend got feature folders; the largest files were split
  (`core/src/index.ts` 1,496 lines by domain, `db.ts` 1,007 → 644, `Settings.tsx` 982 → 102). The
  server app lost 45% of its lines to packages.

**Why so much stays the same.** Matching functions by name, complexity and length, v0.4.4 → v0.4.5
rewrote 31 functions and split off 117 new ones; v0.4.5 → v0.5.1 left all 4,579 unchanged while only
32 of 197 files kept their path. Moving code can't change function metrics, so the complexity rows
are flat for v0.5.x by construction. The measure of a restructure is coupling: propagation cost fell
from 12.0% to 10.1%, and the average file depends on 15% fewer lines. Counted in files instead of
lines it would rise (8.7% → 10.8%), because a split file is reached as several files; that is why
the measure is weighted by lines.

What the restructure didn't do is decouple much. The backend still depends on every server package,
and the entry points (`backend/src/index.ts`, `features/index.ts`) reach about 21,800 lines, the same
as before. Most of the gain is that dependencies are declared, acyclic and checked, not fewer.

The intermediate state **v0.5.0** measured: 13 packages, 0 cycles, backend 43 top-level files /
11,833 lines, 34 dependency edges, mean D 0.34.

## Cohesion of the packages

**Q is the wrong objective for this codebase.** By the numbers the restructure made the split less
modular: Q fell from 0.44 to 0.37, and on the server side 49% of imports stay inside their package,
against 81%. But almost every import that now crosses a package line goes from the backend down to a
library: `kernel` is used by 21 backend files, `store` by 18, `stats` and `privacy` by 15. That is
what a layered design is for, and Q counts it as a weakness. Scoring eight regroupings confirmed it:
merging the small packages into each other moves Q by at most +0.015 (0.371 → 0.386), because their
imports come from the backend, not from each other. Only putting the code back into the backend raises
Q (0.46), and that undoes the split.

For layers the useful questions are different: does every import point down (layers), is each package
one thing (parts), and how wide is its surface (entry files).

| Package (v0.5.1) | Layer | Parts | Entry files / importers | Verdict |
|---|---|---|---|---|
| core | 0 | 1 | 1 / 141 | the base, used through one entry |
| common | 0 | 5 | 6 / 13 | a bundle of helpers by design; keep it small |
| search | 0 | 1 | 1 / 6 | a module |
| providers, store, privacy, tools | 1 | 1 | 1–3 / 1–21 | modules with narrow surfaces |
| markdown | 1 | 2 | 1 / 9 | a module (`env.d.ts`, a type declaration, counts as a part) |
| research, stats | 1 | 3 | 3 / 7–11 | bundles: their files don't use each other |
| editor, documents, kernel | 2 | 1–3 | 1–3 / 3–21 | `kernel` is three parts (events, hooks, services) |
| agents | 2 | **5** | **5 / 10** | five unrelated files; each one used from outside |
| retrieval | 3 | 2 | 4 / 10 | two parts: the library (with chunking, uploads, the worker) and `scratch.ts` |
| apps/backend, apps/frontend | 4, 3 | 1 | — | the apps |

- **Layering holds**: no import points up or sideways, since there are no cycles. The test keeps it so.
- **Surfaces are narrow** for the packages used most (`core` 1 entry, `store` 1, `tools` 3).
- **The real finding is bundles.** `agents` (guardrails, rules, workflows, workspace, APIs) has five
  parts, all used from outside: it groups five features by theme, not one module. `research`, `stats`
  and `kernel` have three parts each. A bundle isn't wrong, but it isn't a module either: each part
  could change on its own. They stay as themed bundles (GAPS.md G29).

The internal ratio and H stay in the report, but they say little about a 3-file package; parts says
it directly.

## v0.9 with the extensions

Measured after the extensions were added to the measured set. Each extension counts as a package
(`extensions/<name>`, `extensions/optional/<name>`).

| Measure | v0.5.1 | v0.9 |
|---|---|---|
| Files, lines | 197 files, 38,260 lines | 371 files, 61,707 lines |
| Functions | 4,579 | 7,627 |
| Highest complexity | 49 | 50 |
| Functions at 21–50 | — | 69 |
| Import cycles | 0 | 0 |
| Propagation cost | 10.1% | 6.8% |
| Modularity Q | 0.37 | 0.41 |
| Largest file | `backend/src/context.ts`, 784 lines | `extensions/knowledge-graph/server/index.ts`, 975 lines |

Propagation cost fell because the extensions are leaves: nothing imports them, so most of their
files reach only `extension-api` and the libraries below it. Q rose for the same reason: an
extension's imports stay mostly inside it or go down to one interface.

The largest files now are `knowledge-graph/server/index.ts` (975 lines: about 38 routes in one
`routes()` function of 515 lines), `core/src/chat.ts` (944), `backend/src/context.ts` (895),
`knowledge-graph/server/store.ts` (756), `frontend/.../Message.tsx` (739) and
`agent-memory/server/store.ts` (733). `context.ts` grew from 784 lines instead of being split
(below, item 3).

### Three large files split after v0.9

Three files that did several jobs were split by moving code, not rewriting it (design-issues D4).
Line counts are as `just metrics` gives them.

| File before | Lines | After |
|---|---|---|
| `knowledge-graph/server/index.ts` | 1,000 | `index.ts` 286 (setup, hooks, the list of mounts); `routes/` 9 files of 33–146 lines; `tools.ts` 131; `fileNames.ts` 20 |
| `backend/src/context.ts` | 917 | `context.ts` 344 (`ContextService`); `context/assemble.ts` 358, `context/budget.ts` 192, `context/attachments.ts` 107 |
| `retrieval/src/library.ts` | 718 | `library.ts` 224 (`Library`, the file list, the status); `libraryIndex.ts` 264, `librarySearch.ts` 180, `libraryScan.ts` 175 |

| Measure | Before | After |
|---|---|---|
| Files, lines | 375 files, 66,614 lines | 391 files, 67,023 lines |
| Functions | 7,637 | 7,665 (the mount functions and the methods that now delegate) |
| Largest file | `knowledge-graph/server/index.ts`, 1,000 lines | `core/src/chat.ts`, 854 lines |
| Longest knowledge-graph function | `routes()`, 515 lines | `mountExtractionRoutes`, 104 lines |
| Import cycles | 0 | 0 |
| Propagation cost | 6.4% (4,235 lines) | 6.7% (4,479 lines) |
| Modularity Q | 0.41 | 0.42 |

Complexity didn't change, since no function was rewritten. Propagation cost rose a little because it
is a mean over files: each of the 16 new files reaches about what the file it came from reached.
`context.ts` still re-exports the names that `chat/` and `routes/` import from it, until those import
from `context/`. `agent-memory/server/store.ts` (823 lines) was left whole: its reads, writes and
graph queries share about ten private helpers over one schema (scope filters, row mappers, the log),
and the jobs that could stand alone (forgetting, episodes) are already in their own files.

## Packages at v0.4.4

| Package | Files | Lines | Mean / max cx | Ce | Ca | I | A | D |
|---|---|---|---|---|---|---|---|---|
| apps/server | 85 | 16,600 | 2.95 / 94 | 3 | 0 | 1.00 | 0.20 | 0.20 |
| apps/web | 73 | 14,903 | 2.41 / 59 | 3 | 0 | 1.00 | 0.12 | 0.12 |
| providers | 11 | 2,656 | 4.72 / 111 | 1 | 1 | 0.50 | 0.28 | 0.22 |
| core | 3 | 1,828 | 2.75 / 16 | 0 | 5 | 0.00 | 0.83 | 0.17 |
| markdown | 9 | 716 | 2.74 / 13 | 1 | 2 | 0.33 | 0.10 | 0.57 |
| editor | 5 | 536 | 2.46 / 19 | 2 | 1 | 0.67 | 0.29 | 0.05 |
| search | 2 | 375 | 3.37 / 14 | 0 | 1 | 0.00 | 0.45 | 0.55 |

At v0.4.4 the package view says little: almost half the code was one server package with three
dependencies, so its internal structure (61 files in one folder, four import cycles) was invisible
to package metrics.

## Packages at v0.5.1

| Package | Files | Lines | Mean / max cx | Ce | Ca | I | A | D | Uses |
|---|---|---|---|---|---|---|---|---|---|
| apps/frontend | 85 | 15,087 | 2.41 / 49 | 3 | 0 | 1.00 | 0.11 | 0.11 | core, editor, markdown |
| apps/backend | 55 | 9,301 | 2.87 / 41 | 13 | 0 | 1.00 | 0.17 | 0.17 | every server package |
| providers | 13 | 2,788 | 3.92 / 29 | 1 | 1 | 0.50 | 0.26 | 0.24 | core |
| core | 14 | 1,864 | 2.75 / 16 | 0 | 14 | 0.00 | 0.83 | 0.17 | — |
| retrieval | 5 | 1,261 | 3.01 / 23 | 5 | 1 | 0.83 | 0.19 | 0.02 | core, kernel, research, store, tools |
| agents | 5 | 1,235 | 3.42 / 29 | 3 | 1 | 0.75 | 0.20 | 0.05 | common, core, tools |
| store | 3 | 1,019 | 3.37 / 32 | 2 | 3 | 0.40 | 0.10 | 0.50 | common, core |
| privacy | 3 | 1,013 | 2.42 / 17 | 2 | 2 | 0.50 | 0.22 | 0.28 | common, core |
| research | 3 | 817 | 3.69 / 36 | 2 | 2 | 0.50 | 0.36 | 0.14 | common, core |
| markdown | 9 | 716 | 2.74 / 13 | 1 | 2 | 0.33 | 0.10 | 0.57 | core |
| tools | 3 | 712 | 2.74 / 15 | 1 | 4 | 0.20 | 0.32 | 0.48 | core |
| documents | 3 | 689 | 4.46 / 32 | 2 | 1 | 0.67 | 0.25 | 0.08 | core, store |
| editor | 5 | 536 | 2.46 / 19 | 2 | 1 | 0.67 | 0.29 | 0.05 | core, markdown |
| stats | 3 | 413 | 2.25 / 12 | 1 | 1 | 0.50 | 0.30 | 0.20 | core |
| search | 3 | 380 | 3.37 / 14 | 0 | 1 | 0.00 | 0.45 | 0.55 | — |
| kernel | 3 | 329 | 2.23 / 8 | 3 | 2 | 0.60 | 0.64 | 0.24 | core, privacy, tools |
| common | 6 | 100 | 2.20 / 4 | 0 | 5 | 0.00 | 0.00 | 1.00 | — |

**Reading the table:**
- **`core`** is the stable foundation it should be: used by 14 packages, using none, and mostly types
  (A 0.83, D 0.17).
- **`common`** sits in the "zone of pain" by the numbers (D 1.00: concrete and depended on), but it's
  100 lines of small, settled helpers (paths, atomic writes, glob matching). That's acceptable as long
  as it stays small; anything with real logic belongs in its own package.
- **`store`** (D 0.50) is concrete and used by three packages: a database class can't be abstract. An
  interface per table group would lower D, but there's no second implementation to justify it.
- **`tools`** (D 0.48) is used by four packages and mostly concrete: the built-in tools themselves.
  Splitting the tool contract (`BuiltIn`, `ToolContext`, `ToolResult`) from the built-ins would make
  the part others depend on abstract.
- **`markdown` and `search`** (D 0.55–0.57) are leaf libraries with one or two users; their distance
  says little.
- **`retrieval`, `agents`, `documents`, `editor`** sit close to the main sequence (D ≤ 0.08).
- **`apps/backend`** still depends on all 13 server packages (Ce 13); that's its job as the wiring.

## Most complex functions (v0.5.1)

| Complexity | Lines | Function |
|---|---|---|
| 49 | 234 | `apps/frontend/src/components/canvas/Canvas.tsx` `DocPane` |
| 48 | 135 | `apps/frontend/src/App.tsx` `App` |
| 44 | 541 | `apps/frontend/src/components/chat/ChatView.tsx` `ChatView` |
| 44 | 149 | `apps/frontend/src/components/chat/Message.tsx` `AssistantMessage` |
| 42 | 189 | `apps/frontend/src/components/settings/ProvidersTab.tsx` `ProviderCard` |
| 41 | 121 | `apps/backend/src/chat/reply.ts` `runWorkflow` |
| 41 | 112 | `apps/backend/src/context.ts` `assembleContext` |
| 40 | 191 | `apps/frontend/src/components/chat/Tools.tsx` `ToolsMenu` |
| 39 | 72 | `apps/backend/src/chat/toolRunner.ts` `runToolCall` (nesting 6) |
| 39 | 103 | `apps/frontend/src/components/settings/Privacy.tsx` `PrivacyMenu` |

Most are React components that render many optional parts; their complexity is conditional
rendering rather than logic.

## Where to improve next

1. **Split the tool contract from the built-in tools** (`tools`, D 0.48), so packages depend on types.
2. **The remaining hotspots at 40–49**, starting with `runToolCall` (deepest nesting) and
   `assembleContext`, then the large components (`DocPane`, `App`, `ChatView`).
3. **`chat/` and `routes/` import from `context/`** instead of the re-exports in `context.ts`, which
   then go (the split itself is done, above).
4. **`core/src/chat.ts` (781 lines)**: models, the conversation tree and the HTTP API reference each
   other; separating them needs a few shared types moved first.
5. **Tests for the frontend's hooks** (`useChatStream`, `useCompare`, `useMessageQueue`): the UI has no
   tests, so changes there are checked by hand.

Update this page with each release that changes the structure (`just metrics`).
