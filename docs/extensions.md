# Extensions

An extension is a package that adds a feature to myllama through a narrow, versioned API instead of
reaching into the server's internals. Features that aren't part of the core (voice, memory, deep
research, the subscription providers…) are built this way. This page describes the mechanism, how to
write an extension and which extensions exist. ARCH.md §2.1 places it in the architecture.

## Kinds of extension

| | Where | Loaded | Turned off |
|---|---|---|---|
| **Built-in** | `extensions/<name>/` | always, at startup | Settings → Services, or `features.disabled` in config.yaml |
| **Optional** | `extensions/optional/<name>/` | only once the user adds it: `just extension add <name>` links it into `~/.myllama/extensions/` | `just extension remove <name>` |

Optional extensions are the ones used at the user's own risk: their manifest has a `risk` field
naming whose terms or license apply. Provider extensions with a `risk` field run only after the user
accepts it in Settings → Providers.

## The package

```
extensions/<name>/
  package.json        manifest in its "myllama" field, dependencies
  tsconfig.json       Node types, no DOM: server/ and the files at the top
  types.ts            types the server and web parts share             (optional)
  server/index.ts     export default defineExtension({...})      (optional)
  web/index.tsx       export default defineWebExtension({...})   (optional)
  web/tsconfig.json   DOM types, no Node: web/ and types.ts
  *.test.ts           tests, run by `just test` with the rest
```

### The manifest

```json
"myllama": {
  "id": "stars",
  "title": "Starred answers",
  "description": "A bookmark on an answer, listed on the Starred page.",
  "api": 1,
  "order": 50,
  "optional": true,
  "server": "./server/index.ts",
  "web": "./web/index.tsx",
  "risk": { "provider": "…", "terms": "https://…", "needs": ["…"], "note": "…" }
}
```

| Field | Meaning |
|---|---|
| `id` | lower-case letters, digits and `-`; its routes are mounted at `/api/ext/<id>` |
| `title`, `description` | shown in Settings → Services |
| `api` | the extension API version it was written for; a newer one than myllama offers is refused with its reason |
| `order` | start order among extensions, lower first (default 100) |
| `optional` | `false` makes it always on (default `true`) |
| `server`, `web` | its two parts, relative to the package |
| `risk` | for an extension used at the user's own risk: whose terms apply (`provider`), a link (`terms`), what it uses (`needs`), and a sentence why (`note`) |

## The server part

```ts
import { defineExtension } from "@myllama/extension-api/server";

export default defineExtension({
  init(ctx) {},                      // create its objects
  hooks: (ctx) => ({}),              // hooks on the chat (context, expand_query, offer_tools, tool_impl…)
  tools: (ctx) => [],                // built-in tools offered to models
  services: (ctx) => [],             // services listed (and restartable) in Settings → Services
  providers: (ctx) => [],            // chat provider types: { type, create(entry) }
  routes: (app, ctx) => {},          // endpoints, mounted at /api/ext/<id>
  publicPath: "/v1",                  // optional: endpoints other programs call with their own credentials
  publicRoutes: (app, ctx) => {},     //   (outside the launch token; the extension checks access, M26)
  stop(ctx) {},
});
```

Each function gets the same `ExtensionContext`: narrow views of what the server shares, never its own
objects.

| `ctx.` | What it gives |
|---|---|
| `id`, `home`, `dataDir` | the extension's id, `~/.myllama`, the data folder |
| `config()` | the settings an extension may read (memory on, voice, tool policies) |
| `broadcast(ev)` | tell the browser something changed (`/api/events`) |
| `secrets` | resolve a secret reference, store a secret (Keychain) |
| `chats` | the store methods extensions may use: conversations, nodes, usage, stars, annotations |
| `db` | the database, for the extension's own tables |
| `projects`, `documents`, `documentChanged()` | projects; canvas documents |
| `prompts.system()` | the system prompt a chat in a project starts from (M26) |
| `uploads.add()` | keep a file the extension made (a sound, M25); a tool returns it in `files` and the answer shows it |
| `worker` | the Python worker: `addExtras()`, `addRuntime()` (packages for `uv run --with` and environment variables), status, voices, speech |
| `models` | resolve a model reference, its billing, its options; `ask()` and `stream()` call a model (below) |
| `search.web()` | the web search set up in Settings → Search |
| `budgets.blocked()` | whether a budget stops a request |
| `privacy.namesFor()`, `privacy.forRequest()` | the name map that masks a chat, or a request outside a chat (a project's switches, M26) |
| `provide(name, impl)` | offer a contract the core or another extension uses (`research`, the deep research runner; `rdf`, the RDF parsers; `knowledgeGraph`, the part of a graph a research run starts from; `memoryFile`, memory.md line by line for memory suggestions) |
| `provided(name)` | the contract another extension provides, or undefined (ask at call time: it may load later) |

**Calling a model.** `ctx.models.ask(ref, messages, opts)` returns the reply's text, and
`ctx.models.stream(ref, request, opts)` its events. Use them for every model call an extension makes,
rather than `resolve()` and the provider's `chat()`. Each call is then handled the same way:

- **Masking.** An online model sees the text masked by the chat's switches (`conversation`), or else
  by the project's (`projectId`). A local model sees the real text. `privacy` sets the name map
  instead; `null` sends the real text.
- **Budgets.** A call to an API model throws `BudgetBlocked` (429) when a budget for its provider or
  project is used up. `budget: false` turns that off for a call that is part of sending a chat, since
  a chat only warns.
- **Usage.** What the provider reports is recorded under `kind` (`extraction`, `template`, `research`,
  `memory`…), with the chat, the answer (`nodeId`) and the project, and appears on the Stats page.
- **Failures.** `ask()` throws `ModelFailed` (503) when the model fails or declines without text.

The model's options from `models.yaml` fill in what the request leaves out. The backend's own calls
use the same path (`apps/backend/src/modelCalls.ts`): a chat's reply and its tool rounds, sub-chats
and workflow steps, ⌘K rewrites, claim checks, compaction, MCP sampling, titles and next-message
suggestions. A chat's reply passes `budget: false`, so a used-up budget shows a warning instead of
stopping it. The calls that stay outside are deep research jobs and the OpenAI-compatible endpoint
(each masks, checks budgets and records usage itself), and local name detection for masking.

Helpers for routes are in `@myllama/extension-api/http`: `parse(c, schema)` reads a JSON body with a
zod schema, `HttpError` and `withErrors()` turn errors into JSON responses, `BudgetBlocked` and
`ModelFailed` included.

**Provider types.** `providers()` returns `{ type, create({ id, options }) }`. A `providers.yaml` entry
of that `type` is then built by the extension; `options` holds the entry's other fields (`binary`,
`models`…). The registry lists a known type whose extension isn't added as "not added".

## The browser part

```tsx
import { defineWebExtension } from "@myllama/extension-api/web";

export default defineWebExtension({
  settingsTabs: [],      // { id, label, after?, Component }
  pages: [],             // { path, title, Component, nav?: { label, icon } }
  App: undefined,        // mounted once for the app (live events)
  chatBadge: undefined,  // next to a chat's title in the sidebar
  projectSection: undefined, // a section in a project's settings
  projectViews: [],      // { id, label, icon?, Component }: a view at /p/<project>/<id>, with a button next to Settings
  documentViews: {},     // { [docType]: Component }: how the canvas shows a type it adds (M19)
  useChat: (p) => ({}),  // a hook called in every chat
});
```

`useChat` gets the chat (`ChatSlotProps`: its messages, the answer being written, `send`, `steer`,
`follow`, `notify`…) and returns what the extension adds to it: composer items, something above the
composer, header actions, an overlay, actions, a block and marks per message (names underlined in
an answer, with a card on hover: the knowledge graph's entities, M43), slash commands, fields for the
message being sent, and its own Stop.

Shared UI (icons, the settings kit, requests, live events, navigation) comes from `@myllama/ui`; parts
of the app an extension uses but that stay in the app (the file editor) from `@myllama/ui/host`. A
page or project view wraps its content in `PageLayout` from `@myllama/ui/page`: it gives the page its
heading (title, icon, description, actions on the right, a link back) and one of three widths,
`text` for reading and forms, `wide` for tables, graphs and panels side by side, or `full`.

The app imports the browser parts of the extensions that are on when the page loads, before it
renders, so the slots don't change while it runs; turning one on or off takes effect after a reload.
Browser parts are built into the app from `extensions/*/web/`, so **optional extensions have server
parts only** for now.

## Rules

- Import `@myllama/extension-api`, `@myllama/ui`, `@myllama/core` and library packages, never `apps/`
  (`kernel/extensions.test.ts` checks).
- A broken extension is listed in Settings → Services with its error and doesn't stop myllama.
- Turned off, its hooks and tools are skipped and its routes answer 404 at once; turning on one that
  didn't start needs a restart.
- An extension creates and changes its own tables through `ctx.db` with `migrate(db, name, steps)`
  from `@myllama/extension-api/migrate`. Each `name` (`knowledge-graph.store`, `notes.annotations`)
  has its version in the `ext_schema` table; on start the steps after it run, each in a transaction,
  and a database from a newer myllama is refused. Add a step at the end; never change one that has
  shipped. The first steps of a table made before v0.9 must accept what is already there
  (`CREATE TABLE IF NOT EXISTS`, `addColumn`).
- Stars and research jobs still have their tables in the core's migrations, from before M34. The
  notes extension's annotations were there too; since v0.9 the extension owns them (the core's
  migration 23 still creates them in a new database, and the extension's first step accepts that).

## Writing one

1. Copy a small extension (`extensions/stars`: a route and a message action) to `extensions/<name>`
   and change the manifest.
2. Put the server logic in `server/`, the UI in `web/`, using only `ctx` and the slots.
3. `pnpm install` (a new workspace package), then `just check`.
4. For an optional extension, put it in `extensions/optional/<name>`, add a `risk` field, and add it
   to your installation with `just extension add <name>`.

## Available extensions

**Built in** (moved out of the core in M34, v0.6.0):

| Extension | What it adds | Server | Browser |
|---|---|---|---|
| `apis` | OpenAPI tools (M18) | `extra_tools`, `tool_impl` hooks | Settings → APIs |
| `agent-memory` | long-term memory as a graph (things, relations, typed values, facts, with history and sources), a budgeted "Recalled memory" card per turn; memories suggested after each answer and checked against memory.md and agent memory, held in an inbox (M39); episodes of compacted and quiet chats, "last time in this project", and decisions and lessons reflected from them (M40); fading into an archive, deleting a chat removes what only it supported, export as JSON and JSON-LD (M41); a `MemoryBackend` interface for other stores (docs/research/agent-memory.md) | its own tables, `context` hook (`recalled`), `after_answer` hook (the extraction queue), `before_compact` hook and an idle check (episodes), `conversation_deleted` hook and a daily sweep (M41), tools `memorize`, `recall`, `relate`, `set_attr`, `query_memory`, `forget` | the Memory graph page with the inbox, a chip in each answer's action row |
| `knowledge-graph` | a knowledge graph from library files (M15): entities and relations with the file, page and quote they came from, merge suggestions, a glossary, a taxonomy, a `graph` canvas type, exports (Turtle, JSON-LD, CSV, GraphML); named graphs, snapshots, imported ontologies and Obsidian vaults (M16); a wiki the model keeps, a page per important entity (M44) | its own tables and graph files, extraction runs in the background, tools `graph_search` and `graph_neighbors` (`offer_tools` with the library), `context` and `expand_query` hooks, the `rdf` contract when it's there, `provide("knowledgeGraph")` for research (M17) and chat facts (`fromChat`, M43), `after_answer` (a chat's attached and canvas documents, M43), `conversation_deleted` (a deleted chat's facts leave the graph, M41), a project's `knowledge-graph.yaml`, the wiki's pages as canvas documents (M44) | the Knowledge graph page with the wiki, the graph view in the canvas, a project's Research basis section and Wiki view (M44), names marked in answers (M43) |
| `rdf` | RDF parsers for ontology import (M16): n3, rdfxml-streaming-parser, jsonld | `provide("rdf")`; nothing fetched from the web | none |
| `memory` | memory files in the context, the `remember` tool | `context`, `offer_tools` hooks, `provide("memoryFile")` (M39) | Settings → Memory, a project's memory, `/remember` |
| `notes` | highlights, tags and notes on answers | its own tables (`annotations`), routes, Markdown export, the `chat_search` hook (highlights found by chat search) | highlighting, the tags menu, the Notes page |
| `templates` | project templates (M27): due diligence on a deal room | its own tables (`tmpl_*`), template files, the steps in the background; uses `knowledgeGraph`, `researchWorkspace` and the library | the Templates page, a project's Template view |
| `research` | deep research; the research workspace (M17) | background jobs (`provide("research")`), a project's question tree (`research_questions`, `research_reports`) | the Research switch with its graph choice, the run's card, Stop; a project's Research tab |
| `openai` | the OpenAI-compatible API for other apps (M26) | `/v1` (`publicPath`, `publicRoutes`), apps and their keys | Settings → Other apps |
| `notebook` | Python notebooks in the canvas (M19) | outputs per version (its own table), the notebook type in the canvas instructions (`context` hook, `canvasTypes`) | the notebook view; cells run with Pyodide in a sandboxed iframe |
| `stars` | starred answers | routes | the star button, the Starred page |
| `voice` | dictation, read aloud, Talk, speech as a file (M25), transcripts of attached sound files (M31) | whisper.cpp and Kokoro services, the `text_to_speech` tool, `provide("transcriber")` | dictation, Talk, Settings → Voice |

**Optional, at your own risk** (`extensions/optional/`, M35, v0.6.1 and after):

| Extension | What it adds | Whose terms apply |
|---|---|---|
| `claude-code` | Claude through your Claude Code login (Claude plan) | Anthropic |
| `codex` | Codex through your Codex CLI login (ChatGPT plan) | OpenAI |
| `vibe` | Mistral through your Vibe login (Le Chat plan) | Mistral |
| `pymupdf` | PyMuPDF as the worker's PDF engine instead of pdfplumber | AGPL-3.0 (PyMuPDF) |

`extensions/optional/README.md` has the links to each provider's terms.
