# 12. Documents and editing

Part of the [design](../DESIGN.md).

## 12.1 Markdown editor

One editor component (`packages/editor`, CodeMirror 6) is used everywhere a markdown file is edited:
global and project `AGENTS.md`, prompt modules, `SKILL.md` files, project documents, the canvas's
edit mode, and the chat-level system prompt. The same component in YAML mode, with schema
validation, edits the config files.

- **Modes:** Source · Split (live preview, scroll-synced) · Preview. The preview uses the shared
  renderer (§2.6), so it matches the chat exactly.
- **Frontmatter:** folded by default; validated against the schema for that file type (prompt
  module, skill, project doc), with errors inline.
- **Token count:** live count for the file and the current selection, for the model that will use it,
  shown in the status bar next to words and lines.
- **Editing aids:** toolbar and shortcuts for headings, emphasis, lists, links, code, and tables
  (table insert + Tab navigation); outline panel from headings; find/replace; pasting a URL over a
  selection makes a link; pasting an image saves it to the document's `assets/` folder and links it.
- **AI commands on a selection** (`Cmd+K`): Rewrite, Shorten, Expand, Fix grammar, or a custom
  instruction. The result appears as an inline diff to accept or reject, never applied silently.
  Uses the configured `editor.model` (default: the current chat model).
  *As built (M33):* in the canvas, ⌘K on a selection opens a panel under it for an instruction;
  `POST /api/rewrite` has the chat's model (masked like the chat) rewrite the selection, the panel
  shows the result, and Replace (⌘↵) puts it in only if the selection is unchanged. No preset
  commands, no `editor.model`, no inline diff.
- **YAML mode** (M33): `language: "yaml"` gives a stream-language highlighter and drops the Markdown
  tools, outline and preview. Saving a config file (`PUT /api/settings/:file/raw`, and
  `PUT /api/files/raw` for `mcp.yaml` and `rules.yaml`) checks it against its schema
  (`yamlCheck.ts`) and names each problem with its line.
- **Saving:** autosave after 1s idle, atomic write (temp file + rename). The file watcher detects
  external edits: with no unsaved changes the editor reloads silently; otherwise it shows a conflict
  banner with a diff and Keep mine / Take theirs.
- **History:** each save is kept as a version in the DB (last 50 per file by default) with restore and diff.
- Markdown source is the single source of truth, so files stay clean for git and other tools.
  There is no WYSIWYG mode; adding one (Milkdown/TipTap) is an open question (GAPS.md).

## 12.2 Canvas for generated documents

Long-form outputs (reports, specs, letters, code files, diagrams, HTML pages) live in a canvas
next to the chat instead of scrolling away in the stream. Both you and the model can edit them,
and every change is a version.

**How a document gets into the canvas**

- The model wraps a standalone deliverable in `<document title="…" type="…">…</document>`. All
  models use this tag convention, tools or not: when `canvas.auto` is `auto` (the default; the
  others are `ask` and `off`) the system prompt describes `<document title type>`, `<document id base>`
  (full rewrite) and `<edit document base><find/><replace/></edit>`. A streaming parser
  (`packages/documents/src/docstream.ts`) splits them from the chat text as the answer streams.
  Deep research reports (§8) always open in the canvas.
- With `canvas.auto: ask` (M33) a new document isn't created: it streams into the answer as a
  `document_offer` part (title, type, content), shown as a card with **Open in canvas**, which
  creates it from that part (`POST /api/nodes/:id/offers/:index/open`; opening twice gives the same
  document). Edits to documents already open still apply. The history shows the model an offered
  document's text, or that it was opened.
- You click **Open in canvas** on a message or code block, run `/canvas [title]`, or create a new document.

**Types:** markdown, code (any language, Shiki-highlighted), mermaid, HTML (previewed in a sandboxed
iframe: `sandbox="allow-scripts"` without same-origin, strict CSP, no network by default), CSV
(grid view), SVG, and notebook (the notebook extension, M19).

**Notebooks** (M19). A notebook is Markdown whose ```python fences are code cells, so models write
and edit it like any document; the extension adds its description to the canvas instructions (the
`context` hook's `canvasTypes`). The canvas shows it with a Run button per cell, **Run all** (in
order, stopping at the first error) and **Restart**. Cells run with Pyodide (pinned version, loaded
from cdn.jsdelivr.net at first use and cached by the browser) in a Web Worker inside a hidden iframe
sandboxed without same-origin; its CSP allows the CDN and nothing else, so a cell can't reach
myllama's API, other sites or the computer's files. The chat's attached files are read by the app
and handed in at `/data/<name>`. Variables carry over between cells while the page is open. A cell
shows its printed output, the value of its last expression (a DataFrame as a table of up to 200
rows), its matplotlib figures (PNG) and errors with the cell's own lines. Outputs are saved per
version (`notebook_outputs`, the extension's own table); a cell whose code is unchanged from another
version shows that run, marked, until it runs again. Export gives the Markdown (`.md`).

**Layout:**

```
┌ canvas ─────────────────────────────────────────────────────────────┐
│ Q3 market report  · markdown   ‹ v4 ›  [Preview|Edit|Split|Diff]     │
│                       [Save to project] [Export ▾] [⧉] [⤢ pop out] ✕ │
├──────────────────────────────────────────────────────────────────────┤
│  # Q3 market report                                                  │
│  …selected text…  ┌ Ask · Edit with instruction · Explain ┐          │
│                   └──────────────────────────────────────┘          │
└──────────────────────────────────────────────────────────────────────┘
```

Opens as a side panel (default), a full-window overlay (`⤢`), or a separate browser window that
stays in sync over SSE. Several documents can be open as tabs.

**Model edits.** `<edit document base><find/><replace/></edit>` blocks give targeted find/replace
edits for long documents; `<document id base>` is a full rewrite, for when most of it changes. Each
block becomes a version tied to the answer's node, and changes stream into the canvas live. Several
edits to one document in one answer make one version. Edits apply to the version on the answer's
branch; finds that don't match exactly once are reported, not retried. The chat shows a compact
card ("Edited *Q3 market report* → v4, 3 changes", click to see the diff).

**Your edits.** Direct edits are saved as `author: user` versions (squashed while you type, one
version per editing session; each carries the leaf it was made on). On the next turn, open
documents go into the context as an "Open documents" segment with id, version and current text,
plus a short note of what you changed since the model last saw it. They go in front of the current
user message, not in the system prompt, so they never stay in the history; earlier answers show as
short notes ("Wrote the document … v1").

**Selection actions.** Select text in the preview or editor → **Ask** (quotes the selection into the
composer), **Edit with instruction** (model returns an edit limited to that range, shown as a diff),
**Explain**.

**Export:** Markdown, self-contained HTML, DOCX via Pandoc (needs Pandoc installed), PDF by printing
the HTML, code as a file with the right extension; Copy as markdown or rich text.

**Data model**

```ts
Document {
  id, title, type, language?,
  conversationId?, projectId?, path?,       // path is set once saved to a project
  currentVersionId, createdAt
}
DocumentVersion {
  id, documentId, parentVersionId?, content,
  author: "user" | "model", nodeId?,          // the chat message that produced it
  modelRef?, createdAt
}
```

Versions link to chat nodes, so the canvas follows the conversation tree: when you switch to another
branch, it shows the version that belongs to that branch (with a note if a newer version exists on
another branch).

*Not built:* the model seeing a notebook's outputs, library files or allowed URLs handed in to a
notebook, a local copy of Pyodide (offline), the `run_python` tool and background scripts (ROAD.md
M19, later); `create_document` / `update_document` as tools (with a `baseVersion` check that returns
the current text).

## 12.3 Project documents

Projects hold documents as well as prompts: reference material, drafts, outputs to keep.

**Adding documents**

- Drag files onto the project page or its Docs panel, or use the file picker.
- **Save to project** from the canvas or any assistant message.
- **Add to project** on an attachment chip in a chat.
- **Link from the library:** pick library files; they are referenced, not copied, and stay in sync.
- **New document:** opens the editor (§12.1) on a new `.md` file.

**Storage.** Everything lives in `projects/<slug>/docs/`. Markdown documents are `.md` files with
frontmatter (`title`, `context`, `source`, `document`); other text files keep their settings in
`project.yaml` under `docs:`. Only text files can be added. Files dropped into `docs/` from Finder
appear automatically.

**Context mode per document**

| Mode | Behaviour |
|---|---|
| `pinned` (default) | full text in every turn of every chat in the project (warns when pinned docs exceed 25% of the default model's window) |
| `manual` | only when @-mentioned in a message |
| `off` | kept in the project, never sent |

**Project page:** a documents table (name, type, size, tokens, context mode, last edited, source
chat), with Open in editor / Open in canvas, bulk mode changes, and a summary bar of pinned tokens
against the default model's context window.

**Indexed documents (M31).** The `indexed` context mode: the document isn't sent, but indexed like a
library file in the scope `project:<id>` (`ProjectDocs.indexed`, synced each turn by
`libraryScope`), and `library_search` or the automatic search find its passages in the project's
chats, with or without the Library switch. No separate `project_search`.

*Not built:* PDF and Word files as project documents (needs file extraction), library links
(`docs.links`), and the model-initiated `save_to_project` tool.
