# Design of myllama's capabilities

What each capability does, how it behaves and how it is built, one section per area (providers,
chat, search and research, library, tools, privacy, context, documents). The architecture is in
[ARCH.md](ARCH.md), the milestones and plans in [ROAD.md](ROAD.md), open questions in
[GAPS.md](GAPS.md), the idea in [IDEA.md](IDEA.md).

A local, single-user chat app that keeps the clean feel of the Ollama chat window and adds
multi-provider endpoints, a full chat UX, tools (files, web, deep research, RAG) and explicit
context management. Everything runs on `localhost`; state lives in `~/.myllama/`.

Status: implemented, revised 2026-11-29. Built: M1–M14, M18, M19 (v1), M20–M26 (M25 without images), M34 and M35 (ROAD.md §1), plus privacy
(pseudonymization and masking, §5.5a), Mistral (API and Vibe subscription, §3.4a, §3.5) and the
later changes listed in ROAD.md §1, such as per-chat library, answer details and starred answers.
Planned: M15–M17, M19 later steps (ROAD.md §2), M27 (ROAD.md §3) and M28–M33 and M36 (ROAD.md §4),
in the order of ROAD.md §5. For users: the
[User Guide](user-guide.md) describes what the app does and how it works; the
[README](../README.md) covers setup, and the [reference](reference.md) every setting and file.

---

## 1. Goals and non-goals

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

Voice (dictation, read-aloud, conversation mode) is built, see §4.7. *Not built:* image generation
(planned, M25, ROAD.md §3).

---

## 2. Parts

One file per area in [design/](design/); section numbers stay the same, so a reference such as
"DESIGN.md §5.3" is found in the file for §5.

- **[3. Endpoints (providers)](design/providers.md)**: 3.1 Unified provider interface; 3.2 Ollama (local); 3.3 Anthropic API; 3.4 OpenAI API; 3.4a Mistral API; 3.5 Claude Code, Codex and Mistral Vibe subscriptions; 3.7 OpenAI-compatible endpoint for other apps (M26); 3.6 Effort / thinking mapping.
- **[4. Chat UX](design/chat.md)**: 4.1 Layout; 4.2 User message actions; 4.3 Composer controls; 4.4 Assistant message actions; 4.5 Conversation tree; 4.6 Markdown rendering; 4.7 Voice.
- **[5. Additional functionality](design/functionality.md)**: 5.1 File upload and extraction pipeline; 5.2 Web search; 5.3 Deep research; 5.4 RAG over a shared library folder; 5.4a Knowledge graph from the library (M15); 5.5 Tool runtime and MCP; 5.5a Pseudonymization; 5.6 Routing and source verification.
- **[6. Context management](design/context.md)**: 6.1 Context assembly order; 6.2 Context usage view; 6.3 Projects and modular prompts; 6.4 Skills; 6.4a Memory; 6.5 Compaction; 6.6 Token and usage statistics.
- **[7. Documents and editing](design/documents.md)**: 7.1 Markdown editor; 7.2 Canvas for generated documents; 7.3 Project documents.

---

## Elsewhere

- **Architecture** (stack, layout, packages, structure, configuration, API): [ARCH.md](ARCH.md).
- **Milestones and roadmap:** [ROAD.md](ROAD.md).
- **Open design questions,** with answers and assumptions: [GAPS.md](GAPS.md).
- **Why myllama exists:** [IDEA.md](IDEA.md); **what each version brought:** [RELEASE.md](RELEASE.md).
