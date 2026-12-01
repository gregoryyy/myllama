# Design of myllama's capabilities

What each capability does, how it behaves and how it is built, one section per area (providers,
chat, search and research, library, tools, privacy, context, documents). The architecture is in
[ARCH.md](ARCH.md), the milestones and plans in [ROAD.md](ROAD.md), open questions in
[GAPS.md](GAPS.md), the idea in [IDEA.md](IDEA.md).

A local, single-user chat app that keeps the clean feel of the Ollama chat window and adds
multi-provider endpoints, a full chat UX, tools (files, web, deep research, RAG) and explicit
context management. Everything runs on `localhost`; state lives in `~/.myllama/`.

Status: implemented, revised 2026-11-29. Built: M1–M14, M18, M19 (v1), M20–M26 (M25 without images), M34 and M35 (ROAD.md §1), plus privacy
(pseudonymization and masking, §11), Mistral (API and Vibe subscription, §1.4a, §1.5) and the
later changes listed in ROAD.md §1, such as per-chat library, answer details and starred answers.
Planned: M15–M17, M19 later steps (ROAD.md §2), M27 (ROAD.md §3) and M28–M33 and M36 (ROAD.md §4),
in the order of ROAD.md §5. For users: the
[User Guide](user-guide.md) describes what the app does and how it works; the
[README](../README.md) covers setup, and the [reference](reference.md) every setting and file.

---

## Goals and non-goals

**Goals**

- One chat window for local Ollama models, Anthropic and OpenAI API models, and your Claude Code /
  Codex subscriptions on this machine.
- Every message is editable, copyable, retryable and branchable; the conversation is a tree, not a list.
- You always see what is in the context window and why (system prompt, project modules, skills,
  files, RAG hits, history) and how many tokens each part costs.
- Generated documents open in a canvas where you and the model edit them together, and can be
  kept as project documents; every markdown file the app uses has a built-in editor.
- Token use and cost are recorded for every call and shown per message, per chat and over time.
- Settings are editable both in the UI and as plain files in `~/.myllama/`, and the two stay in sync.
- Works fully offline with Ollama (local embeddings, local extraction, optional local search via SearXNG).

**Non-goals**

- Multi-user / auth / remote hosting. The server binds to `127.0.0.1` only.
- Mobile UI.
- Forking the Ollama Go app. myllama is a standalone TypeScript app that reproduces the Ollama chat
  look (single column, model picker in the composer, minimal chrome) and talks to Ollama over its HTTP API.
  Ollama is MIT-licensed, so borrowing UI ideas or assets later is possible, but we do not depend on its internals.

Voice (dictation, read-aloud, conversation mode) is built, see §2.7. *Not built:* image generation
(planned, M25, ROAD.md §3).

---

## Topics

One file per topic in [design/](design/), numbered 1–12. Code and other docs cite them as
"DESIGN.md §N" or "§N.M".

**Models and conversation**

- **§1 [Endpoints (providers)](design/01-providers.md)**: 1.1 Unified provider interface; 1.2 Ollama (local); 1.3 Anthropic API; 1.4 OpenAI API; 1.4a Mistral API; 1.5 Claude Code, Codex and Mistral Vibe subscriptions; 1.7 OpenAI-compatible endpoint for other apps (M26); 1.6 Effort / thinking mapping.
- **§2 [Chat UX](design/02-chat.md)**: 2.1 Layout; 2.2 User message actions; 2.3 Composer controls; 2.4 Assistant message actions; 2.5 Conversation tree; 2.6 Markdown rendering; 2.7 Voice.
- **§3 [Context management](design/03-context.md)**: 3.1 Context assembly order; 3.2 Context usage view; 3.3 Projects and modular prompts; 3.4 Skills; 3.4a Memory; 3.5 Compaction; 3.6 Token and usage statistics.

**Knowledge and retrieval**

- **§4 [File upload and extraction pipeline](design/04-files.md)**: Attached files have to reach every model in a form it can read, whatever the file type and whatever the model supports.
- **§5 [RAG over a shared library folder](design/05-library.md)**: Your own papers and notes should be searchable in chats without uploading them each time.
- **§6 [Web search](design/06-web-search.md)**: Answers about current events need the web, through the model's own search where it has one and a local backend where it hasn't.
- **§7 [Knowledge graph from the library (M15)](design/07-knowledge-graph.md)**: Text search finds passages; a graph of entities and relations lets answers follow connections and name where each fact came from.
- **§8 [Deep research](design/08-research.md)**: Some questions need many searches and a written, cited report, which one long completion can't do reliably. A project's research workspace keeps a tree of such questions and writes one report from the answered tree (M17).
- **§9 [Source verification](design/09-source-verification.md)**: You should see what an answer drew on and whether its citations hold up.

**Acting and privacy**

- **§10 [Tool runtime and MCP](design/10-tools.md)**: Models act through tools; one runtime runs the built-in ones and those from MCP servers under the same rules.
- **§11 [Data masking (pseudonymization)](design/11-data-masking.md)**: Names and identifiers shouldn't leave the machine when a chat goes to an online provider.

**Output**

- **§12 [Documents and editing](design/12-documents.md)**: 12.1 Markdown editor; 12.2 Canvas for generated documents; 12.3 Project documents.

---

## Elsewhere

- **Architecture** (stack, layout, packages, structure, configuration, API): [ARCH.md](ARCH.md).
- **Milestones and roadmap:** [ROAD.md](ROAD.md).
- **Open design questions,** with answers and assumptions: [GAPS.md](GAPS.md).
- **Why myllama exists:** [IDEA.md](IDEA.md); **what each version brought:** [RELEASE.md](RELEASE.md).
