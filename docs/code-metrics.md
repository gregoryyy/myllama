# Myllama: Code Metrics

Static metrics of the codebase, measured by `pnpm metrics` (`utils/code-metrics.mjs`), comparing
**v0.4.5** (before the restructure) with **v0.5.1** (after it). The script parses every source file
under `apps/<app>/src` and `packages/<package>/src` (tests excluded) with the TypeScript parser that
Vite already brings. `pnpm metrics -- --json` prints the raw numbers; `METRICS_ROOT=<checkout>` measures
another checkout, such as an older version in a worktree. `utils/code-metrics.test.ts` runs with the
other tests and keeps the limits below.

## What is measured

| Metric | Meaning |
|---|---|
| Complexity | McCabe's cyclomatic complexity per function: 1, plus one for each `if`, ternary, loop, `catch`, `case` and `&&` / `\|\|` / `??`. Nested functions count on their own. Above about 20 a function gets hard to test; above 50 it's hard to change safely. |
| Lines, nesting | Lines per function and file; the deepest nesting of `if`, loops, `switch` and `try` in a function. |
| Fan-in / fan-out | How many files import a file, and how many it imports (relative and `@myllama/…` imports). |
| Import cycles | Groups of files that import each other, directly or through others, across packages too. |
| **Ce** (efferent coupling) | How many workspace packages a package uses. |
| **Ca** (afferent coupling) | How many workspace packages use it. |
| **I** (instability) | Ce / (Ca + Ce): 0 means everything depends on it and it depends on nothing (hard to change), 1 the reverse. |
| **A** (abstractness) | Exported types and interfaces / all exports. |
| **D** (distance from the main sequence) | \|A + I − 1\|: 0 is the ideal balance (stable packages abstract, unstable ones concrete). Near 1 with I ≈ 0 is the "zone of pain": concrete and depended on. |

Package metrics are Robert C. Martin's; here they treat `apps/backend` and `apps/frontend` as packages too.

## Limits enforced by the tests

- **No function above complexity 50.** The highest is 49.
- **No import cycles.** There were four at v0.4.5; there are none now, and the test allows none.

## v0.4.5 → v0.5.1

| Measure | v0.4.5 | v0.5.1 | Change |
|---|---|---|---|
| Source files | 197 | 221 | +24 (splits and new package entry files) |
| Lines | 38,127 | 38,260 | +133 (imports, package headers) |
| Functions | 4,579 | 4,579 | — |
| Complexity: 99th percentile / highest | 20 / 49 | 20 / 49 | — (v0.4.5 already split the hotspots) |
| Functions above 20 / above 50 | 44 / 0 | 44 / 0 | — |
| **Import cycles** | **4** | **0** | −4 |
| **Largest folder** | `apps/server/src`, 61 files | `apps/frontend/src/components/chat`, 26 files | the backend's top level 61 → 17 files |
| Files over 500 lines | 15 | 14 | −1 |
| Largest file | `core/src/index.ts`, 1,496 lines | `backend/src/context.ts`, 784 lines | `core` split by domain (largest part `chat.ts`, 781) |
| `db.ts` | 1,007 lines | 644 lines | migrations and row helpers in their own files |
| `Settings.tsx` | 982 lines | 102 lines | one file per tab (largest `ProvidersTab.tsx`, 285) |
| Workspace packages (excluding the apps) | 5 | **15** | +10 |
| Backend app | 86 files, 16,833 lines | 55 files, 9,301 lines | −45% of its lines moved into packages |
| Package dependency edges | 10 | 41 | the server's parts now depend on each other explicitly |
| Mean instability I / mean distance D (packages) | 0.30 / 0.32 | 0.43 / 0.30 | closer to the main sequence |

Complexity didn't change: this release moved code, it didn't rewrite it. What changed is **where
code lives and how it depends on itself**: the server's parts are packages with declared, acyclic
dependencies, the frontend has feature folders, and the three largest files are split.

The intermediate state **v0.5.0** (UI folders and large-file splits on top of the first packages)
measured: 13 packages, 0 cycles, backend 43 top-level files / 11,833 lines, 34 dependency edges,
mean D 0.34.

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
3. **`context.ts` (784 lines)**, the largest file: split assembly, the meter and calibration; it stays
   in the backend because it needs settings, projects, project documents, skills and providers
   (GAPS.md G19).
4. **`core/src/chat.ts` (781 lines)**: models, the conversation tree and the HTTP API reference each
   other; separating them needs a few shared types moved first.
5. **Tests for the frontend's hooks** (`useChatStream`, `useCompare`, `useMessageQueue`): the UI has no
   tests, so changes there are checked by hand.

Update this page with each release that changes the structure (`pnpm metrics`).
