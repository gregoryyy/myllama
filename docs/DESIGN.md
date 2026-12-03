# Design of myllama's capabilities

What each capability does, how it behaves and how it is built, one section per area (providers,
chat, search and research, library, tools, privacy, context, documents). The architecture is in
[ARCH.md](ARCH.md), the milestones and plans in [ROAD.md](ROAD.md), open questions in
[GAPS.md](GAPS.md), the idea in [IDEA.md](IDEA.md).

A local, single-user chat app that keeps the clean feel of the Ollama chat window and adds
multi-provider endpoints, a full chat UX, tools (files, web, deep research, RAG) and explicit
context management. Everything runs on `localhost`; state lives in `~/.myllama/`.

Status: implemented, revised 2026-12-03. Built: M1–M27 (M19 as v1, M25 without images), M30–M35,
M37–M47 (ROAD.md), plus privacy (pseudonymization and masking, §11), Mistral (API
and Vibe subscription, §1.4a, §1.5) and the later changes listed in ROAD.md §1. The v0.7 line
(phase 2) added agent memory (§3.4a), the knowledge graph with ontologies, vaults, named graphs, its
use in chats and a wiki (§7), the research workspace (§8) and the first project template. The v0.8
line (phase 3) has added privacy for images, addresses, birth dates and agents (M30, §11), retrieval
quality (M31, §5), MCP and skills (M32, §10), everyday polish (M33, §2, §12), APIs the model learns
itself (M46, §10), personal assistants that answer only from the user's facts (M45, §3.3) and a
security review with its fixes (M28, SEC.md); next are M29 and M36 images once Ollama serves them, in
the order of ROAD.md §5. For users: the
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
(M36, once Ollama serves image models).

---

## Concepts it implements

myllama is meant as a reference implementation: each design section should make the method it
builds recognizable, name it as the literature does, and say where the build departs from it. The
works are listed in [research/literature.md](research/literature.md); the research questions they
serve (Q1 reliability of small models, Q2 memory and context structures, Q3 relation structures
from documents) are in [IDEA.md](IDEA.md#2-the-research).

| Concept | Where (section, milestone) | Built as | Literature |
|---|---|---|---|
| Hybrid retrieval: BM25 and dense vectors fused by reciprocal rank fusion | §5, M9 | FTS5 and sqlite-vec, 40 hits each, RRF with k = 60 | |
| Cross-encoder reranking with a retrieval eval (recall@5, MRR) | §5, M31 (planned) | a reranker in the Python worker over the fused hits | |
| Query expansion with entity aliases | §5, §7, M42 | the graph's other names added to library searches | |
| On-demand retrieval by handles instead of stuffing the context | §3, M21 | list, outline, read tools over documents | [Packer et al. 2023] |
| Context assembly and compaction with a token budget | §3 | ordered parts, a meter, summaries with kept rules | [Packer et al. 2023] |
| Long-term agent memory: episodic, semantic, procedural; text, graph, attributes; a budgeted recall card | §3.4a, M37 | the agent-memory store and its tools | [Du 2026], [Alake et al. 2026] |
| Bi-temporal facts (valid from / to, superseded, as-of queries) | §3.4a, M37, M41 | versioned items, relations and values | [Rasmussen et al. 2025] |
| Extraction with confirmation and contradiction handling | §3.4a, M39 | suggestions after each answer, an inbox | [Chhikara et al. 2025] |
| Episodes and reflection | §3.4a, M40 | summaries of quiet chats, lessons citing them | [Park et al. 2023] |
| Forgetting: decay by disuse with a growing half-life, deletion along provenance | §3.4a, M41 | a daily sweep, a chat's deletion cascading on evidence | [Du 2026] |
| Memory evaluation against a long-context control, with calibration | §3.4a, M38, M47 | `apps/memeval` | [LongMemEval] |
| Knowledge graph construction with provenance (every fact cited to a quote) | §7, M15 | extraction runs, mentions per file and page | [Edge et al. 2024], [KGGen] |
| Entity resolution | §7, M15 | merge suggestions | [Peeters et al. 2025] |
| Ontology-steered extraction (SKOS, OWL, RDF) | §7, M16 | imported ontologies and vocabularies | [LLMs4OL], [SPIRES], [Text2KGBench] |
| GraphRAG in chats, entity linking in answers | §7, M42, M43 | the graph part of a turn, names marked in answers | [Edge et al. 2024], [HippoRAG 2] |
| A wiki written from cited sources, edits kept | §7, M44 | a page per important entity, versioned | [STORM] |
| Deep research: plan, search, read, cited report; a question tree | §8, M12, M14, M17 | research jobs and the research workspace | [STORM], [Co-STORM] |
| Citation verification | §9 | consistency checks and a model check per cited page | |
| Tool use in a loop, MCP, guardrails | §10, M18, M22 | the tool runtime, hooks and rules | |
| Pseudonymization and named-entity recognition | §11, M13, M30 | lasting placeholders, GLiNER or a local model, patterns, images blacked out | [GLiNER] |

Where the table has no reference, the method is standard and the section describes it. The v0.8 and
v0.9 lines make this map clean: each design section opens with the concept it implements, and the UI
uses the same names, so a reader can go from a paper to the code and to what they see.

## Topics

One file per topic in [design/](design/), numbered 1–12. Code and other docs cite them as
"DESIGN.md §N" or "§N.M".

**Models and conversation**

- **§1 [Endpoints (providers)](design/01-providers.md)**: 1.1 Unified provider interface; 1.2 Ollama (local); 1.3 Anthropic API; 1.4 OpenAI API; 1.4a Mistral API; 1.5 Claude Code, Codex and Mistral Vibe subscriptions; 1.7 OpenAI-compatible endpoint for other apps (M26); 1.6 Effort / thinking mapping.
- **§2 [Chat UX](design/02-chat.md)**: 2.1 Layout; 2.2 User message actions; 2.3 Composer controls; 2.4 Assistant message actions; 2.5 Conversation tree; 2.6 Markdown rendering; 2.7 Voice.
- **§3 [Context management](design/03-context.md)**: 3.1 Context assembly order; 3.2 Context usage view; 3.3 Projects and modular prompts; 3.4 Skills; 3.4a Memory (memory.md and agent memory); 3.5 Compaction; 3.6 Token and usage statistics.

**Knowledge and retrieval**

- **§4 [File upload and extraction pipeline](design/04-files.md)**: Attached files have to reach every model in a form it can read, whatever the file type and whatever the model supports.
- **§5 [RAG over a shared library folder](design/05-library.md)**: Your own papers and notes should be searchable in chats without uploading them each time.
- **§6 [Web search](design/06-web-search.md)**: Answers about current events need the web, through the model's own search where it has one and a local backend where it hasn't.
- **§7 [Knowledge graph from the library (M15)](design/07-knowledge-graph.md)**: Text search finds passages; a graph of entities and relations lets answers follow connections and name where each fact came from. Ontologies, Obsidian vaults, named graphs and snapshots (M16), the graph in chats and names marked in answers (M42, M43), and a wiki the model keeps (M44).
- **§8 [Deep research](design/08-research.md)**: Some questions need many searches and a written, cited report, which one long completion can't do reliably. A project's research workspace keeps a tree of such questions and writes one report from the answered tree (M17).
- **§9 [Source verification](design/09-source-verification.md)**: You should see what an answer drew on and whether its citations hold up.

**Acting and privacy**

- **§10 [Tool runtime and MCP](design/10-tools.md)**: Models act through tools; one runtime runs the built-in ones and those from MCP servers under the same rules.
- **§11 [Data masking (pseudonymization)](design/11-data-masking.md)**: Names and identifiers shouldn't leave the machine when a chat goes to an online provider, also in images and in what an agent reads (M30).

**Output**

- **§12 [Documents and editing](design/12-documents.md)**: 12.1 Markdown editor; 12.2 Canvas for generated documents; 12.3 Project documents.

---

## Elsewhere

- **Architecture** (stack, layout, packages, structure, configuration, API): [ARCH.md](ARCH.md).
- **Milestones and roadmap:** [ROAD.md](ROAD.md).
- **Open design questions,** with answers and assumptions: [GAPS.md](GAPS.md).
- **Research notes** behind the memory and retrieval work (agent memory, its evaluation, PDF extraction, licensing): [research/](research/README.md).
- **Why myllama exists:** [IDEA.md](IDEA.md); **what each version brought:** [RELEASE.md](RELEASE.md).
