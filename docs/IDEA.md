# Idea and purpose of myllama

myllama has three ideas behind it: a product idea (the app itself), a research idea (what the app is
used to find out) and a process idea (how it was built, and what that is meant to show). The [README](../README.md) states the goals in short; this page
explains them.

## 1. The product

myllama is a local chat app. It puts every model one person uses in one window: local models through
Ollama, the Claude, ChatGPT/Codex and Mistral plans they already pay for (through Claude Code, the
Codex CLI and Mistral Vibe on this machine), the Anthropic, OpenAI and Mistral APIs, and
OpenAI-compatible servers. Everything runs on this machine, and its state lives in plain files in
`~/.myllama/`.

Around the chat it adds what real work needs, and it makes each part visible and controllable rather
than automatic and hidden:

- **The context is visible.** The meter shows what goes into each request and what each part costs,
  and the exact request can be inspected.
- **The conversation is a tree.** Every message can be edited, retried with another model or branched;
  nothing is lost.
- **Sources are checked.** Web search, deep research and a library of the user's own folders cite
  their sources, and citations can be checked against them.
- **Online models see less.** Names and identifiers are masked before text leaves the machine, and
  answers come back with the real values.
- **Cost is accounted for.** Every model call is recorded with its tokens and cost.
- **Settings are files.** Everything editable in the app is also a plain file, and the two stay in
  sync.

How the process runs day to day is in [SDLC.md](SDLC.md). The [user guide](user-guide.md) describes the app for its users; [DESIGN.md](DESIGN.md) describes how
it is built.

## 2. The research

myllama is also a research instrument for **small language models (SLMs)** run locally through
Ollama. Experiments run through its API (the OpenAI-compatible endpoint and `/api`). Every request
records its context, sources, cost and answer, which are the measurements an experiment needs. The
aim is to close the gap between small and large models on factual questions by organizing what the
small ones are given.

### Q1. How reliable and predictable can SLMs be made?

Measure how far memory organization reduces hallucination on factual queries, and estimate a
confidence for each answer. Methods act at two points:
- **A priori:** build the right memory context and expand it with retrieval.
- **A posteriori:** check the answer against ground truth or primary sources.

### Q2. Which memory and context structures give SLMs focused, precise instructions?

Find the structures that keep a small model on task. This leads to methods that manage memory, and
to retrieval that avoids the common flaws of plain RAG.

### Q3. How can relation structures be built from the documents in scope?

Build entities and relations from every document in scope, not only from memory. They are built ad
hoc or steered by existing ontologies and knowledge graphs, and extended by annotation. They feed Q2
as context and Q1 as ground truth.

The roadmap for each question is in [ROAD.md](ROAD.md) §6. The notes and literature are in
[research/](research/README.md).

## 3. The process

myllama is also an experiment in how software gets built. Its **general goal** is to find the most
reliable way to build software that needs a minimum of human input for a maximum of control. The
person sets direction, reviews and decides; agents do the implementation, testing and documentation.
"Reliable" means the result stays correct, explainable and changeable as it grows, not only that it
runs today.

Three goals serve that general goal.

### 3.1 Kick the tires of vibe coding with Claude Code

The first goal is to judge the quality of vibe coding with Claude Code's unofficial "2.0" approach,
now that the capabilities of both the model and its harness seem to have improved a lot. myllama is
built that way: a person states what they want in plain words, and the agent plans, writes, tests,
documents, measures and releases it, in one straight line of commits on main.

What is judged: whether the code holds up (tests, live checks, code metrics), whether the design stays
coherent as features accumulate, how much human steering it takes, and where it breaks down. The
release notes record what each cycle taught; the code metrics record the code's state over time.

### 3.2 Compare it with the structured approach

The second goal is to compare this with an earlier, more structured approach used in VS Code:

- **Claude and Codex, with adversarial review** by a co-agent.
- **A structured set of files** steering the work: ROAD (the roadmap), GAPS (open questions with
  their assumptions), TODO (milestone goals), DONE (a detailed log of implementation notes, deviations
  and insights the agent can learn from) and ASSR (assurance: requirements and their evidence).
- **Pull requests as the unit of delivery,** with sometimes up to ten features developed in parallel,
  where vibe coding works in one straight line of commits.

That structure lets the person pin context to individual tasks, but the overall context still bleeds
into the task at hand. It is an evolutionary step towards an OrgFab-like steering structure: it leaves
out OrgFab's logic constraints and assumes that steering LLM tasks through context is reliable when
the context is small enough and sharply defined. The comparison asks which approach gives more control
for less human input, and at what cost.

myllama has picked up parts of that structure along the way, where the vibe-coding process needed
them: [GAPS.md](GAPS.md) for design questions, [RELEASE.md](RELEASE.md) for deviations and insights,
and [static-analysis.md](static-analysis.md) for the code's measurable state.

### 3.3 Feed OrgFab Gist and Gate

The third goal is to serve as input to **OrgFab Gist and Gate**, which distill an AI-generated codebase
and validate it against a representation of its requirements and constraints, or against its formal
variant, the OrgFab digital twin.

myllama is a realistic test case for that: a codebase of about 38,000 lines written almost entirely by
agents, with its requirements spread over a design document, release notes, design questions and the
code itself. Gist would distill what it actually is and does; Gate would check it against what it was
meant to be. The more explicit myllama's documents are about requirements, assumptions and
deviations, the more there is to validate against.
