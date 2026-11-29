# Myllama: Code Metrics

Static metrics of the codebase as of **v0.4.5** (2026-11-29), measured by `pnpm metrics`
(`utils/code-metrics.mjs`). The script parses every source file under `apps/<app>/src` and
`packages/<package>/src` (tests excluded) with the TypeScript parser that Vite already brings, so
nothing extra is installed. `utils/code-metrics.test.ts` runs with the other tests and keeps the
two limits below.

## What is measured

| Metric | Meaning |
|---|---|
| Complexity | McCabe's cyclomatic complexity per function: 1, plus one for each `if`, ternary, loop, `catch`, `case` and `&&` / `\|\|` / `??`. Nested functions count on their own. Above about 20 a function gets hard to test; above 50 it's hard to change safely. |
| Lines | Lines per function and per file. |
| Nesting | The deepest nesting of `if`, loops, `switch` and `try` inside a function. |
| Fan-in / fan-out | How many files import a file, and how many files it imports. High fan-in marks foundations; high fan-out marks coordinators. |
| Import cycles | Groups of files that import each other, directly or through others. |

## Limits enforced by the tests

- **No function above complexity 50.** None is today; the highest is 49.
- **No new import cycles.** The four cycles below are listed as known; the test also fails when one
  of them disappears, so the list stays current.

## Current state

| Measure | Value |
|---|---|
| Code | 197 files, 38,127 lines, 4,579 functions |
| Complexity | median 1, 90th percentile 6, 99th percentile 20, highest 49 |
| Functions by complexity | 1–10: 4,392 · 11–20: 143 · 21–50: 44 · above 50: 0 |
| Import cycles | 4 |

### Most complex functions

| Complexity | Lines | Function |
|---|---|---|
| 49 | 234 | `apps/web/src/components/Canvas.tsx` `DocPane` |
| 48 | 135 | `apps/web/src/App.tsx` `App` |
| 44 | 541 | `apps/web/src/components/ChatView.tsx` `ChatView` |
| 44 | 149 | `apps/web/src/components/Message.tsx` `AssistantMessage` |
| 42 | 189 | `apps/web/src/components/Settings.tsx` `ProviderCard` |
| 41 | 121 | `apps/server/src/chat/reply.ts` `runWorkflow` |
| 41 | 112 | `apps/server/src/context.ts` `assembleContext` |
| 40 | 191 | `apps/web/src/components/Tools.tsx` `ToolsMenu` |
| 39 | 72 | `apps/server/src/chat/toolRunner.ts` `runToolCall` (nesting 6) |
| 39 | 103 | `apps/web/src/components/Privacy.tsx` `PrivacyMenu` |

Most of the remaining hotspots are React components that render many optional parts; their
complexity comes from conditional rendering rather than logic, so they are lower risk than the
stream handlers were.

### Largest files

| Lines | Functions | File |
|---|---|---|
| 1,496 | 19 | `packages/core/src/index.ts` (all shared types) |
| 1,007 | 79 | `apps/server/src/db.ts` (every table) |
| 982 | 123 | `apps/web/src/components/Settings.tsx` (every settings tab) |
| 784 | 74 | `apps/server/src/context.ts` |
| 755 | 66 | `apps/web/src/components/Message.tsx` |
| 599 | 96 | `apps/web/src/components/ChatView.tsx` |

### Folders

| Files | Lines | Folder |
|---|---|---|
| 61 | 13,420 | `apps/server/src` (top level) |
| 55 | 11,932 | `apps/web/src/components` |
| 16 | 1,652 | `apps/web/src/hooks` |
| 13 | 2,788 | `packages/providers/src` |
| 11 | 1,837 | `apps/server/src/chat` |
| 11 | 1,172 | `apps/server/src/features` |

### Dependencies

- **Most imported:** `web/api.ts` (48), `web/icons.tsx` (33), `server/config.ts` (25),
  `web/router.ts` (25), `web/util.ts` (24), `server/db.ts` (21), `server/projects.ts` (16),
  `server/events.ts` (15).
- **Importing most:** `web/ChatView.tsx` (37), `server/chat/reply.ts` (21), `server/kernel/feature.ts`
  (20), `server/index.ts` (18), `web/App.tsx` (18).

### Import cycles

1. `config.ts ↔ guardrails.ts ↔ projects.ts ↔ rules.ts ↔ yamlFile.ts` (server)
2. `retrieval.ts ↔ scratch.ts ↔ tools.ts` (server)
3. `core/index.ts ↔ core/tokens.ts`
4. `search/index.ts ↔ search/searxng.ts`

## Where to improve next

1. **Break the four import cycles.** Split `config.ts` into its schema and a settings store that
   imports nothing from myllama, so rules and guardrails depend on config and not the reverse; move
   tool definitions apart from the tools that use retrieval; move the shared types out of the two
   package entry files.
2. **Split the server into packages** (the 61-file folder): `kernel`, `store`, `privacy`,
   `retrieval`, `research`, `agents`, with the app keeping only features, routes and wiring. Do it
   after the cycles are gone, one package at a time.
3. **Split the large files by domain:** `db.ts` per table group, `core/index.ts` per domain,
   `Settings.tsx` one tab per file.
4. **The remaining hotspots at 40–49**, starting with `runToolCall` (deepest nesting) and
   `assembleContext`, then the large components (`DocPane`, `App`, `ChatView`).
5. **Tests for the web app's hooks** (`useChatStream`, `useCompare`, `useMessageQueue`): the chat
   view has no tests today, so changes there are checked by hand.

Update this page with each release that changes the structure (run `pnpm metrics`).
