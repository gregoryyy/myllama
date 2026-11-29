# How agent memory should work

A synthesis of [Du 2026] and [Alake et al. 2026] (see literature.md). It describes how memory for an
LLM agent should behave, where the two papers agree, where they leave gaps, and what that means for
myllama.

The design that applies this report is in agent-memory.md. Both papers were read through their
arXiv HTML versions, partly as summaries. Section numbers refer to Du 2026 unless marked otherwise.

## 1. The short version

- **Memory is a policy, not a database.** What gets written, what gets kept and what gets read are
  decisions. A bad write pollutes many later steps (Du §2).
- **Keep the raw record, derive everything else.** Messages are the evidence. Summaries, facts and
  profiles are derived from them, point back to them, and can be rebuilt (Du §7; Alake §3).
- **Different kinds of memory need different handling.** Working, episodic, semantic and procedural
  memory differ in lifetime, structure and how they are read (Du §3.1).
- **Scope every record.** User, agent, project and thread are first-class dimensions. Scope filters
  are not authorization: enforce access where the data lives (Alake §3).
- **Read on a budget.** Each turn gets a compact card: summary, profile and the best few memories,
  within a fixed token budget, instead of a growing history (Alake §4). Du §7 asks that retrieval be
  gated and budgeted as well.
- **Manage continuously.** Deduplicate, resolve conflicts, consolidate and forget. Most systems skip
  this step, and the benchmarks show it: most systems fail at selective forgetting (Du §8).
- **Measure it.** Log every memory operation, write regression tests for memory behaviour, and
  evaluate on multi-session tasks, not only on retrieval accuracy (Du §8).

## 2. The loop

Du §2 frames memory as a loop with three steps:

```
read:    a_t     = π(x_t, R(M_t, x_t), g_t)        act on input, retrieved memory, goal
write:   M_{t+1} = U(M_t, x_t, a_t, o_t, r_t)      update memory from what happened
manage:  U is not an append: it filters, canonicalizes, deduplicates, scores, resolves, deletes
```

Every design question sits in one of three places: what U keeps, how R chooses, and how the store
changes in between. Oracle's architecture follows the same split. An active core (the client)
handles extraction, summarizing and search orchestration. A passive store persists records,
enforces scope and searches. The store also works without an LLM, using explicit writes and plain
retrieval.

## 3. What kinds of memory there are (Du §3)

Du §3 describes memory along three axes. A design should state its position on each one.

### 3.1 Temporal scope: what the memory is about

| Kind | Holds | Lifetime | Example |
|---|---|---|---|
| Working | the current context window | one turn or session | history, the open document |
| Episodic | timestamped events: turns, tool calls, outcomes | long, rarely changed | "on 3 May we chose Ollama over vLLM" |
| Semantic | abstracted facts and preferences | long, revised | "the user prefers metric units" |
| Procedural | verified skills, plans and lessons | long, versioned | a skill, or "run tests before release" |

Moving between the kinds is the hard part. Episodes should become facts, and repeated facts should
become lessons. Du notes this consolidation is "rarely automatic" in current systems.

### 3.2 Substrate: where memory lives

| Substrate | Good at | Weak at |
|---|---|---|
| Context text (summaries, scratchpads) | always visible, no retrieval error | cost, and drift through repeated summaries |
| Vector store | "what's similar to this?" | "what caused what?", exact filters |
| Structured (SQL, key-value, knowledge graph) | exact queries, joins, time ranges | needs a schema and careful writes |
| Executable (skill libraries) | reusable procedures | only procedures |
| Hybrid | each part used where it is strong | complexity |

Du calls hybrid the production norm, with MemGPT's core, recall and archival tiers as the example.
Oracle is hybrid too: a relational backbone with vector search over chunked records.

### 3.3 Control policy: who decides

- **Heuristic:** fixed rules, such as top-k retrieval, summarizing every n turns, or expiring after d
  days. Predictable and cheap.
- **Prompted:** the model calls memory operations as tools (MemGPT's `core_memory_append`,
  `archival_memory_search`). Flexible, but the model's judgment varies.
- **Learned:** operations trained with reinforcement learning (AgeMem). Not practical for a local
  app, but the operation log is the data it would need.

In practice the three are combined. Heuristics guard the budget, prompted tools cover explicit
intent, and the log keeps learning possible later.

## 4. Writing: what gets into memory

Both papers agree that writing is where quality is decided.

1. **Filter.** Drop low-signal content (greetings, restatements). Set the threshold by risk: a
   medical or legal domain should store less, and store it more carefully (Du §7.1).
2. **Canonicalize.** Normalize dates, names and quantities before storing, so later comparisons
   work (Du §7.1).
3. **Deduplicate.** Check against what is already stored before adding (Du §7.1). Oracle lists dedup
   and merge as future work.
4. **Tag.** Store a timestamp, source, task label and confidence with every record (Du §7.1). Add a
   scope: user, agent and thread (Alake §3).
5. **Keep provenance.** Every derived record points to the messages it came from. Rank what the user
   said above what the agent inferred (Du §7.3).
6. **Probation for inferences.** New inferred memories wait in a hot buffer. They are promoted after
   re-verification, dedup and importance scoring, and expire if never confirmed. This is Du's
   dual-buffer design (Du §7).
7. **Write asynchronously.** Extraction costs an LLM call. Do it off the answer path, as Oracle does
   on `add_messages` (Du §7; Alake §4).

## 5. Managing: how memory changes over time

- **Conflicts.** Supersede instead of overwriting: version by time and prefer the newest. Flag
  contradictions for a consolidation sweep or for the user, and rank sources (user statement over
  inference) (Du §7.3). Oracle describes no conflict mechanism. It only measures knowledge updates
  (94.9% on LongMemEval's category).
- **Consolidation.** Periodic sweeps merge duplicates, promote confirmed items and turn episodes into
  facts and lessons (Du §7).
- **Reflection.** Generative Agents cluster observations into reflections, and ExpeL contrasts
  successful and failed runs (Du §4). Safeguards:
  - each reflection cites its episodes;
  - confidence decays without confirmation;
  - each one is checked for contradictions;
  - unvalidated reflections expire.
- **Forgetting.** MemoryBank uses Ebbinghaus-style decay that use and importance reinforce, while
  most systems use a hard TTL or capacity limits (Du §7). Archive rather than delete. Deletion the
  user asks for must cascade to everything derived from that record. In Oracle, deleting a thread
  removes thread-scoped data, while user-level and agent-level memories persist.
- **Summarization drift.** Repeated summaries lose early instructions. The remedy is keeping the raw
  record and pinning what must not be summarized away (Du §4.1). myllama's kept `rule:` lines (M21)
  do this.

## 6. Reading: what reaches the model

1. **Gate.** Not every turn needs retrieval. Decide per step (Du §7.2).
2. **Filter by scope and type first** (Alake §5), then search.
3. **Combine candidates.** Use dense retrieval, BM25 and metadata filters, then rerank: a fast
   filter first, then a cross-encoder (Du §4.2).
4. **Score.** Mix relevance, recency (exponential decay) and importance, as Generative Agents do. Du
   gives no weights, so tune them on your own data.
5. **Budget.** Split tokens between memory and the task (Du §7.2). Oracle's context card fits the
   summary and memories into a budget. It reports about 1,300 input tokens per request at turn 80,
   against about 13,900 for the flat history.
6. **Expand around hits.** Oracle widens a hit to its neighbouring messages (window expansion on
   BEAM). Du §9.2 proposes following "causal parent" links at retrieval time.
7. **Latency.** Retrieval adds roughly 200–500 ms. Retrieve in parallel with other preparation (Du §7.2).

## 7. Governance

- Scope filters are not an authorization boundary. Enforce access in the store (Alake §3).
- Raw messages stay the evidentiary record even when derived memories change (Alake §3).
- Track leakage and deletion compliance as metrics (Du §8).
- Every memory operation goes in an inspectable log (Du §4.4: wrong evictions in MemGPT fail
  silently).

## 8. Evaluating memory

| Layer (Du §8) | Measure |
|---|---|
| Task | success on multi-session tasks |
| Memory quality | retrieval precision and recall, contradiction rate, staleness |
| Efficiency | latency, memory tokens per request, storage growth |
| Governance | leakage, deletion compliance |

The benchmarks to use:
- **LoCoMo and LongMemEval:** long conversations.
- **MemoryAgentBench:** retrieval, test-time learning, long-range understanding and selective
  forgetting.
- **MemoryArena:** multi-session agentic tasks. Models that saturate LoCoMo fall to 40–60% here.

Oracle's own results show where systems are still weak. On BEAM, multi-session reasoning scored 0.17
and event ordering 0.36. Du's advice:
- start with context plus retrieval, and instrument it;
- ablate the write policy, retrieval and compression separately;
- keep memory regression tests.

## 9. What neither paper settles

| Gap | Du | Oracle | Consequence |
|---|---|---|---|
| Scoring weights, thresholds, decay formulas | not given | one sweep (summary trigger ~10k tokens) | tune and measure locally |
| Conflict algorithm | principles only | none | versioned records and a review inbox |
| Structured relations between concepts | KG named as a substrate (§3.2), triplets (RET-LLM, §4.2), causal links proposed (§9.2) | graph provenance listed as future work | a versioned memory graph is a design choice to validate, not a settled practice |
| Procedural memory | taxonomy only | future work | link to existing skills for now |
| Dedup and forgetting in a product | described | future work | build it, and test selective forgetting explicitly |

## 10. What this means for myllama

| Principle | myllama now | Gap |
|---|---|---|
| Raw record kept | chat nodes are never rewritten; compaction is non-destructive (§6.5) | — |
| Drift guard | kept `rule:` lines and Keep (M21) | — |
| Working memory on a budget | context meter, auto-compaction | — |
| Scoped long-term memory | memory.md (user and project); agent-memory scopes (user, project, chat) | an agent scope, if agents get their own memory |
| Provenance | agent-memory evidence table (chat id) | exact message ids |
| Structured memory | agent-memory graph: entities, versioned relations, typed values | evaluation still has to show it pays |
| Budgeted per-turn card | agent-memory "Recalled memory" card (1,500 tokens) | gating, and a setting |
| Asynchronous extraction and probation | — | M39 |
| Episodes and reflection | compaction summaries exist | M40 |
| Forgetting and cascading deletes | archive only | M41 |
| Hybrid retrieval | FTS (bm25) | vectors and reranking (M31) |
| Operation log and evaluation | `amem_log`, unit tests | memory trace and a LongMemEval-style set (M38) |

In short: myllama already follows the papers' rules for working memory (raw record, drift guard,
budget). M37 supplies the substrate (scoped, sourced, versioned, structured) and prompted control.
Most of what the papers say goes wrong in practice still lies ahead: automatic writes,
consolidation, forgetting and evaluation.
