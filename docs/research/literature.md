# Literature

Papers the research notes and designs in this folder draw on. Each entry says what it is used for and
where. Its **Related** line names the entries it builds on, competes with, or is evaluated by, using
the same bracket keys.

## 1. How the works relate

Solid arrows mean "builds on or extends". Dashed arrows mean "evaluates or re-examines". Dotted
lines without arrowheads join rivals or alternatives.

```mermaid
flowchart TB
  subgraph Memory
    Park[Generative Agents] --> Du[Du 2026 survey]
    MemGPT --> Du
    Du -.- Oracle[Oracle Agent Memory]
    MemGPT --> Sleep[Sleep-time compute]
    Zep[Zep / Graphiti] -.- Mem0
    Mem0 -.- AMEM[A-MEM]
    TrueMem[True Memory] -.- Mem0
  end
  subgraph Graphs
    GraphRAG --> HippoRAG2[HippoRAG 2]
    RAPTOR -.- HippoRAG2
    GraphRAG --> KGGen
    Peeters[LLM entity matching] --> KGGen
  end
  subgraph Ontologies
    LLMs4OL --> OLLM
    LLMs4OL --> OntoLearner
    OLaLa -.- LLMs4OM -.- LogMap[LogMap LLM oracle]
    STORM --> CoSTORM[Co-STORM]
  end
  subgraph Spans
    GLiNER --> GLiNER2
    GLiNER --> GLiREL
    GLiNER -.- NuNER
    Gilardi[LLM annotators] --> Routed[Confidence-routed annotation]
    GLiNER --> INTACT[Masking checks: INTACT]
  end
  subgraph Retrieval
    LiM[Lost in the Middle] --> RULER --> NoLiMa
    Qwen3[Qwen3 Embedding] -.- BGE[BGE M3] -.- Nomic[nomic-embed]
    RAGAS --> ARES
  end
  subgraph Benchmarks
    LoCoMo --> LongMemEval
    MAB[MemoryAgentBench]
    BEAM
  end
  LoCoMo -.-> Mem0 & Zep
  LongMemEval -.-> Oracle & Zep & TrueMem
  BEAM -.-> Oracle
  MAB -.-> Mem0 & MemGPT & HippoRAG2
  GBench[GraphRAG-Bench, re-evaluations] -.-> GraphRAG & HippoRAG2
  Text2KGBench -.-> SPIRES
```

Read across the groups, there are three threads. **Memory systems** grow from Generative Agents and
MemGPT, and Du's survey frames them. **Graphs** grow from GraphRAG, and independent benchmarks
re-examine their gains. **Ontologies and spans** feed both of the other threads.

## 2. Agent memory

**[Du 2026]** Pengfei Du. *Memory for Autonomous LLM Agents: Mechanisms, Evaluation, and Emerging
Frontiers.* arXiv:2603.07670 (cs.AI), March 2026. https://arxiv.org/abs/2603.07670

A survey of agent memory from 2022 to early 2026.
- §2 formalizes memory as a write, manage and read loop.
- §3 is a unified taxonomy along three axes: temporal scope, representational substrate and control
  policy.
- §4 covers five mechanism families: compression, retrieval stores, reflection, hierarchical virtual
  context and learned control.
- §7 covers engineering: the write path, the read path, conflicts and provenance.
- §8 covers evaluation (LoCoMo, MemBench, MemoryAgentBench, MemoryArena).
- §9.2 covers open problems, including causally grounded retrieval.

Related: surveys [Park et al. 2023], [Packer et al. 2023], [LoCoMo], [MemoryAgentBench], [MemoryArena]; does not cite Mem0, Zep/Graphiti, A-MEM or HippoRAG in its main text (bibliography not fully checked); [Alake et al. 2026] came later, with no citation link known.

Used in: memory-model.md and agent-memory.md, where it supplies the taxonomy and the write and read rules.

**[Alake et al. 2026]** Richmond Alake, Cesare Bernardis, Paul Cayet, Luca Engel, Damien Hilloulin,
Sungpack Hong, Allen Hosler, Nickolas Kavantzas, Ingo Kossyk, Son Le, Rhicheek Patra, Kartik
Talamadupula, Valentin Venzin. *Oracle Agent Memory as an Enterprise Memory Substrate for
Long-Horizon AI Agents.* arXiv:2607.13157 (cs.AI, cs.DB), July 2026, CC BY-NC-ND.
https://arxiv.org/abs/2607.13157

A system paper. Its data model has threads, messages, memories and actor profiles, all scoped by
user, agent and thread, on a relational store with vector search. It describes:
- an active client core over a passive store;
- context cards and thread summaries under a token budget;
- raw messages kept as evidence;
- authorization enforced in the database.

It reports 93.8% on LongMemEval and BEAM results up to 10M tokens. These are the authors' own
numbers, for one configuration.

Related: an independent system that fits [Du 2026]'s taxonomy (no citation link known); evaluated on [LongMemEval] and [BEAM]; compare [Rasmussen et al. 2025] and [Chhikara et al. 2025].

Used in: memory-model.md and agent-memory.md, where it supplies the record model, scoping and the
context card.

## 3. Agent memory, further systems

Entries added by the methods survey. Where an entry says "authors not recorded in the notes", its title is a descriptive label, not the exact title; check the arXiv page. Titles and lead authors of other entries come from background knowledge and should be checked the same way.

**[Packer et al. 2023]** Charles Packer et al. *MemGPT: Towards LLMs as Operating Systems.* arXiv:2310.08560, 2023. https://arxiv.org/abs/2310.08560

Virtual context management with paging between memory tiers. Compared with Letta's pinned blocks and the memory.md plus card split.

Related: compared with [Rasmussen et al. 2025]; continued in Letta's [Sleep-time compute]; tested independently in [MemoryAgentBench].

Used in: methods-survey.md.

**[Park et al. 2023]** Joon Sung Park et al. *Generative Agents: Interactive Simulacra of Human Behavior.* arXiv:2304.03442, 2023. https://arxiv.org/abs/2304.03442

Observation log, reflection and recency, importance and relevance retrieval. Basis for the card's scoring and for reflection in M40.

Related: surveyed in [Du 2026]; its recency, importance and relevance scoring is reused by agent-memory's card.

Used in: methods-survey.md.

**[Rasmussen et al. 2025]** Preston Rasmussen et al. *Zep: A Temporal Knowledge Graph Architecture for Agent Memory.* arXiv:2501.13956, 2025. https://arxiv.org/abs/2501.13956

Graphiti's bi-temporal edges with LLM-flagged contradiction handling. Source for adding transaction time next to valid time (M39 and M41).

Related: competes with [Chhikara et al. 2025] (disputed [LoCoMo] numbers); compared with [Packer et al. 2023]; evaluated on [LongMemEval].

Used in: methods-survey.md.

**[Chhikara et al. 2025]** Prateek Chhikara et al. *Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory.* arXiv:2504.19413, 2025. https://arxiv.org/abs/2504.19413

ADD/UPDATE/DELETE/NOOP extraction and a graph variant; vendor LoCoMo numbers and token savings used for card budgeting.

Related: competes with [Rasmussen et al. 2025]; compares [A-MEM]; evaluated on [LoCoMo]; independently tested in [MemoryAgentBench].

Used in: methods-survey.md.

**[A-MEM]** Wujiang Xu et al. *A-MEM: Agentic Memory for LLM Agents.* arXiv:2502.12110 (NeurIPS 2025). https://arxiv.org/abs/2502.12110

Zettelkasten-style notes with keywords, tags and links. Borrowed for FTS keywords and see-also edges; in-place rewriting is not.

Related: compared in [Chhikara et al. 2025].

Used in: methods-survey.md.

**[Sleep-time compute]** Kevin Lin et al. *Sleep-time Compute: Beyond Inference Scaling at Test-time.* arXiv:2504.13171, 2025. https://arxiv.org/abs/2504.13171

Offline reasoning before queries arrive. Supports idle-time consolidation (M40); a reasoning-task result, not a memory benchmark.

Related: from Letta, the [Packer et al. 2023] line.

Used in: methods-survey.md.

**[True Memory]** (authors not recorded in the notes) *Storage Is Not Memory.* arXiv:2605.04897, May 2026. https://arxiv.org/abs/2605.04897

Verbatim events in one SQLite file with a multi-stage retrieval pipeline; self-reported results. SQLite precedent and support for keeping raw messages.

Related: stores verbatim events, unlike extraction-based [Chhikara et al. 2025]; evaluated on [LoCoMo] and [LongMemEval].

Used in: methods-survey.md.

## 4. KG construction and GraphRAG

**[Edge et al. 2024]** Darren Edge et al. *From Local to Global: A Graph RAG Approach to Query-Focused Summarization.* arXiv:2404.16130, 2024. https://arxiv.org/abs/2404.16130

Microsoft GraphRAG: entity graph plus community summaries. Reference for why community pipelines are too costly locally (M15).

Related: re-examined by [Unbiased GraphRAG evaluation], [GraphRAG-Bench] and [RAG vs GraphRAG]; compared in [HippoRAG 2]; run on small models in [Local GraphRAG on 8 GB].

Used in: methods-survey.md.

**[HippoRAG 2]** Bernal Jimenez Gutierrez et al. *From RAG to Memory: Non-Parametric Continual Learning for Large Language Models.* arXiv:2502.14802, 2025. https://arxiv.org/abs/2502.14802

OpenIE triples with Personalized PageRank; also supplies the indexing-cost reproduction table. Model for graph_search over SQLite adjacency tables (M15).

Related: compares [Edge et al. 2024] and [RAPTOR]; evaluated in [GraphRAG-Bench] and [MemoryAgentBench].

Used in: methods-survey.md.

**[KGGen]** Belinda Mo et al. *KGGen: Extracting Knowledge Graphs from Plain Text with Language Models.* arXiv:2502.09956 (NeurIPS 2025). https://arxiv.org/abs/2502.09956

Entity and edge resolution by clustering, BM25 plus embedding neighbours and an LLM judge. Template for M15 entity resolution.

Related: compares [Edge et al. 2024]; its entity resolution judge follows [Peeters et al. 2025].

Used in: methods-survey.md.

**[RAPTOR]** Parth Sarthi et al. *RAPTOR: Recursive Abstractive Processing for Tree-Organized Retrieval.* arXiv:2401.18059 (ICLR 2024). https://arxiv.org/abs/2401.18059

Recursive cluster summaries without a graph; the cheapest summary method in the cost table. Possible later option for long documents.

Related: compared in [HippoRAG 2].

Used in: methods-survey.md.

**[Unbiased GraphRAG evaluation]** (authors not recorded in the notes) *Re-evaluation of GraphRAG methods under judge bias.* arXiv:2506.06331, 2025. https://arxiv.org/abs/2506.06331

Shows position, length and trial bias in LLM-judge win rates and smaller graph gains. Reason to avoid pairwise judge win rates in M31 and M38.

Related: re-evaluates [Edge et al. 2024]; see also [GraphRAG-Bench] and [RAG vs GraphRAG].

Used in: methods-survey.md.

**[GraphRAG-Bench]** (authors not recorded in the notes) *GraphRAG-Bench.* arXiv:2506.05690 (ICLR 2026). https://arxiv.org/abs/2506.05690

Independent comparison: plain RAG wins on simple facts, graphs help on complex reasoning, with prompt-token counts per method.

Related: evaluates [Edge et al. 2024] and [HippoRAG 2]; see also [Unbiased GraphRAG evaluation].

Used in: methods-survey.md.

**[RAG vs GraphRAG]** (authors not recorded in the notes) *Systematic evaluation of RAG and GraphRAG.* arXiv:2502.11371, 2025. https://arxiv.org/abs/2502.11371

Finds the two complementary; supports a graph that augments chunk retrieval.

Related: compares [Edge et al. 2024] with plain RAG; see also [GraphRAG-Bench].

Used in: methods-survey.md.

**[Peeters et al. 2025]** Ralph Peeters, Aaron Steiner, Christian Bizer *Entity Matching using Large Language Models.* arXiv:2310.11244 (EDBT 2025). https://arxiv.org/abs/2310.11244

LLMs match fine-tuned matchers zero- and few-shot and generalize to unseen entities. Basis for the judge step in entity resolution.

Related: the judging step used in [KGGen]-style entity resolution; ontology matching counterpart: [LLMs4OM].

Used in: methods-survey.md.

**[GLiNER]** Urchade Zaratiana et al. *GLiNER: Generalist Model for Named Entity Recognition using Bidirectional Transformer.* arXiv:2311.08526 (NAACL 2024). https://arxiv.org/abs/2311.08526

Zero-shot span NER with free-text labels. Detector behind M13 masking and the span stage of M15.

Related: continued by [GLiNER2] and [GLiREL]; alternative [NuNER]; masking quality examined by [INTACT] and [Textual cues in sanitized text].

Used in: methods-survey.md.

**[GLiREL]** Jack Boylan et al. *GLiREL: Generalist Model for Zero-Shot Relation Extraction.* arXiv:2501.03172 (NAACL 2025). https://arxiv.org/abs/2501.03172

Zero-shot relation classification over supplied entities. Candidate relation stage for M15.

Related: extends [GLiNER] to relations; alternative [ReLiK].

Used in: methods-survey.md.

**[ReLiK]** Riccardo Orlando et al. *ReLiK: Retrieve and LinK, Fast and Accurate Entity Linking and Relation Extraction.* arXiv:2408.00103 (ACL Findings 2024). https://arxiv.org/abs/2408.00103

Closed-schema joint entity linking and relation extraction; needs an entity catalogue. Considered, not recommended by default.

Related: alternative to [GLiREL] with a closed schema.

Used in: methods-survey.md.

**[Local GraphRAG on 8 GB]** (authors not recorded in the notes) *Local GraphRAG study on 8 GB VRAM (unverified).* arXiv:2605.20815, 2026 (unverified). https://arxiv.org/abs/2605.20815

Reports that models below about 7B fail structured output. Seen only in search results.

Related: runs [Edge et al. 2024]-style pipelines on small models; see [Structured-output benchmark].

Used in: methods-survey.md.

## 5. Ontology learning and ontology-steered extraction

**[LLMs4OL]** Hamed Babaei Giglou et al. *LLMs4OL: Large Language Models for Ontology Learning.* arXiv:2307.16648 (ISWC 2023). https://arxiv.org/abs/2307.16648

Finds foundation models insufficient alone for ontology construction. Reason M16 imports ontologies and does not learn them.

Related: continued by [LLMs4OL 2025 participant]; tasks also addressed by [OLLM] and [OntoLearner].

Used in: methods-survey.md.

**[LLMs4OL 2025 participant]** (authors not recorded in the notes) *Few-shot RAG and embedding ensembles for LLMs4OL 2025.* arXiv:2508.19428, 2025. https://arxiv.org/abs/2508.19428

Shows term-typing and taxonomy results vary widely by ontology and that retrieval helps.

Related: a 2025 entry in the [LLMs4OL] challenge.

Used in: methods-survey.md.

**[OLLM]** Andy Lo et al. *End-to-End Ontology Learning with Large Language Models.* arXiv:2410.23584 (NeurIPS 2024). https://arxiv.org/abs/2410.23584

Generates ontology subgraphs and proposes embedding-based graph metrics. Reference only.

Related: generates whole subgraphs, unlike the task-by-task [LLMs4OL]; see [OntoLearner].

Used in: methods-survey.md.

**[OntoLearner]** (authors not recorded in the notes) *OntoLearner.* arXiv:2607.01977, 2026. https://arxiv.org/abs/2607.01977

MIT library with 180 ontologies; failures track ontology complexity. Candidate test data for M16.

Related: benchmarks [LLMs4OL]-style tasks; see [OLLM].

Used in: methods-survey.md.

**[Ontogenia]** (authors not recorded in the notes) *Ontology generation from competency questions with LLMs.* arXiv:2503.05388, 2025. https://arxiv.org/abs/2503.05388

LLM ontology drafts rival novices but contain recurring errors. Supports review-first design.

Related: ontology generation from competency questions; compare [OLLM].

Used in: methods-survey.md.

**[SPIRES]** J. Harry Caufield et al. *Structured Prompt Interrogation and Recursive Extraction of Semantics (SPIRES).* arXiv:2304.02711 (Bioinformatics 2024). https://arxiv.org/abs/2304.02711

Schema-driven recursive prompting then grounding to ontology IDs. Pattern for M16 steered extraction.

Related: schema-steered extraction measured by [Text2KGBench]; output reliability: [Structured-output benchmark].

Used in: methods-survey.md.

**[Text2KGBench]** Nandana Mihindukulasooriya et al. *Text2KGBench: A Benchmark for Ontology-Driven Knowledge Graph Generation from Text.* arXiv:2308.02357, 2023. https://arxiv.org/abs/2308.02357

Metrics for ontology conformance, fact accuracy and hallucination. Template for evaluating M15 and M16.

Related: evaluates ontology-guided extraction such as [SPIRES].

Used in: methods-survey.md.

**[Structured-output benchmark]** (authors not recorded in the notes) *Structured output benchmark (unverified).* arXiv:2604.25359, 2026 (unverified). https://arxiv.org/abs/2604.25359

Constrained decoding guarantees syntax but barely changes value accuracy. Seen only as a search snippet.

Related: bears on [SPIRES] and [Local GraphRAG on 8 GB].

Used in: methods-survey.md.

**[OLaLa]** (authors not recorded in the notes) *Ontology matching with open LLMs and retrieval.* arXiv:2311.03837, 2023. https://arxiv.org/abs/2311.03837

Retrieve top-k candidates then let an LLM decide; pattern for mapping extracted labels to SKOS concepts.

Related: ontology matching, alongside [LLMs4OM] and [LogMap LLM oracle].

Used in: methods-survey.md.

**[LLMs4OM]** (authors not recorded in the notes) *LLMs4OM: retrieval plus LLM ontology matching.* arXiv:2404.10317, 2024. https://arxiv.org/abs/2404.10317

Retrieval-then-LLM matching on 20 datasets. Same pattern as OLaLa.

Related: ontology matching, alongside [OLaLa] and [LogMap LLM oracle].

Used in: methods-survey.md.

**[LogMap LLM oracle]** (authors not recorded in the notes) *LLM as oracle for uncertain LogMap mappings.* arXiv:2508.08500, 2025. https://arxiv.org/abs/2508.08500

Ranked highly in OAEI 2025 bio-ml; supports LLM adjudication only on uncertain matches.

Related: ontology matching, alongside [OLaLa] and [LLMs4OM].

Used in: methods-survey.md.

**[STORM]** Yijia Shao et al. *Assisting in Writing Wikipedia-like Articles From Scratch with Large Language Models.* arXiv:2402.14207 (NAACL 2024). https://arxiv.org/abs/2402.14207

Multi-perspective pre-writing and cited article generation. Academic evidence for the M16 wiki.

Related: continued by [Co-STORM].

Used in: methods-survey.md.

**[Co-STORM]** Yucheng Jiang et al. *Into the Unknown Unknowns: Engaged Human Learning through Participation in Language Model Agent Conversations.* arXiv:2408.15232, 2024. https://arxiv.org/abs/2408.15232

User-steered multi-agent discussion; supports user steering of wiki updates.

Related: extends [STORM].

Used in: methods-survey.md.

## 6. Annotation and NER

**[W3C Web Annotation]** Robert Sanderson, Paolo Ciccarese, Benjamin Young (eds.) *Web Annotation Data Model.* W3C Recommendation, 2017 (a specification, not a paper). https://www.w3.org/TR/annotation-model/

TextQuote and TextPosition selectors and version states. Reference for M23 highlight anchoring.

Related: anchors highlights; span detection comes from [GLiNER].

Used in: methods-survey.md.

**[GLiNER2]** (authors not recorded in the notes) *GLiNER2: schema-driven multi-task information extraction.* arXiv:2507.18546 (EMNLP 2025 demos). https://arxiv.org/abs/2507.18546

One Apache-2.0 model for NER, classification and structured extraction. Candidate successor for M13 detection.

Related: successor of [GLiNER].

Used in: methods-survey.md.

**[NuNER]** Sergei Bogdanov et al. *NuNER: Entity Recognition Encoder Pre-training via LLM-Annotated Data.* arXiv:2402.15343 (EMNLP 2024). https://arxiv.org/abs/2402.15343

LLM-annotated pre-training of a 125M MIT encoder. Shows LLM annotation can distil into a small NER model.

Related: alternative to [GLiNER]; trained on LLM-annotated data, the approach [Gilardi et al. 2023] studies.

Used in: methods-survey.md.

**[Gilardi et al. 2023]** Fabrizio Gilardi, Meysam Alizadeh, Mael Kubli *ChatGPT Outperforms Crowd-Workers for Text-Annotation Tasks.* arXiv:2303.15056, 2023. https://arxiv.org/abs/2303.15056

LLM annotation beats crowd workers on most tasks; context for suggestion features, with the caveat that results are task-dependent.

Related: followed by [Confidence-routed annotation]; data approach behind [NuNER].

Used in: methods-survey.md.

**[Confidence-routed annotation]** (authors not recorded in the notes) *Using LLM verbalized confidence to choose items for human labelling.* arXiv:2408.15204, 2024. https://arxiv.org/abs/2408.15204

Routing by confidence while keeping valid statistics; pattern for suggestion review.

Related: builds on [Gilardi et al. 2023].

Used in: methods-survey.md.

**[Textual cues in sanitized text]** (authors not recorded in the notes) *Evaluating sanitization beyond explicit identifiers (unverified).* arXiv:2504.21035, 2025 (unverified). https://arxiv.org/abs/2504.21035

Reports that much information stays inferable after entity masking. Seen only in search results.

Related: tests masking such as [GLiNER]-based; see [INTACT].

Used in: methods-survey.md.

**[INTACT]** (authors not recorded in the notes) *LLM-based text anonymization with a guess-the-original test (unverified).* arXiv:2412.12928, 2024 (unverified). https://arxiv.org/abs/2412.12928

Chooses replacements by testing whether an LLM can recover the original. Seen only in search results.

Related: masking replacement check; see [Textual cues in sanitized text].

Used in: methods-survey.md.

## 7. Retrieval and context

**[Lost in the Middle]** Nelson F. Liu et al. *Lost in the Middle: How Language Models Use Long Contexts.* arXiv:2307.03172, 2023. https://arxiv.org/abs/2307.03172

Accuracy is best at the start and end of context. Supports small, ordered retrieved payloads.

Related: followed by [RULER] and [NoLiMa].

Used in: methods-survey.md.

**[RULER]** Cheng-Ping Hsieh et al. *RULER: What's the Real Context Size of Your Long-Context Language Models?.* arXiv:2404.06654 (COLM 2024). https://arxiv.org/abs/2404.06654

Only about half of models claiming 32K+ stay satisfactory at 32K. Justification for token budgets.

Related: extends [Lost in the Middle]; see [NoLiMa].

Used in: methods-survey.md.

**[NoLiMa]** Ali Modarressi et al. *NoLiMa: Long-Context Evaluation Beyond Literal Matching.* arXiv:2502.05167 (ICML 2025). https://arxiv.org/abs/2502.05167

Long-context quality falls fastest when matches are not literal. Reason FTS5 alone needs a vector channel or query rewriting.

Related: extends [RULER] to non-literal matches.

Used in: methods-survey.md.

**[ACE]** Qizheng Zhang et al. *Agentic Context Engineering.* arXiv:2510.04618 (ICLR 2026). https://arxiv.org/abs/2510.04618

Evolving playbook context via generation, reflection and curation, against lossy rewriting. Supports kept rules and append-and-curate compaction.

Related: context curation; see [Compaction-friendly benchmarks].

Used in: methods-survey.md.

**[Is Grep All You Need?]** (authors not recorded in the notes) *Is Grep All You Need?.* arXiv:2605.15184, 2026. https://arxiv.org/abs/2605.15184

Agentic grep often beats vector retrieval on a LongMemEval sample, but depends on the harness.

Related: agentic search compared with embeddings such as [Qwen3 Embedding]; evaluated on [LongMemEval] and [LoCoMo].

Used in: methods-survey.md.

**[LMEB]** (authors not recorded in the notes) *Agentic grep on LoCoMo (unverified).* arXiv:2603.12572, 2026 (unverified). https://arxiv.org/abs/2603.12572

Token cost per query of agentic grep. Seen only in search results.

Used in: methods-survey.md.

**[Compaction-friendly benchmarks]** (authors not recorded in the notes) *Benchmarks Are Surprisingly Compaction-Friendly (unverified).* arXiv:2610.31778, 2026 (unverified). https://arxiv.org/abs/2610.31778

Second-hand repetition of the tool-result clearing gain. Seen only in search results.

Related: see [ACE].

Used in: methods-survey.md.

**[Fusion survey]** (authors not recorded in the notes) *Retrieval fusion survey (unverified).* arXiv:2606.24937, 2026 (unverified). https://arxiv.org/abs/2606.24937

RRF behaviour on BRIGHT; reason to keep fusion switchable. Seen only in search results.

Related: combines lexical retrieval with embedders such as [Qwen3 Embedding] and [BGE M3].

Used in: methods-survey.md.

**[Qwen3 Embedding]** Yanzhao Zhang et al. *Qwen3 Embedding: Advancing Text Embedding and Reranking Through Foundation Models.* arXiv:2506.05176, 2025. https://arxiv.org/abs/2506.05176

Apache-2.0 embedding and reranker models in three sizes; candidates for M31 and M31.

Related: alternatives [nomic-embed], [BGE M3]; fused per [Fusion survey].

Used in: methods-survey.md.

**[nomic-embed]** Zach Nussbaum et al. *Nomic Embed: Training a Reproducible Long Context Text Embedder.* arXiv:2402.01613 (TMLR). https://arxiv.org/abs/2402.01613

Apache-2.0 8192-token embedder with open data; candidate embedder.

Related: alternatives [Qwen3 Embedding], [BGE M3]; see [Late chunking].

Used in: methods-survey.md.

**[BGE M3]** Jianlv Chen et al. *BGE M3-Embedding: Multi-Lingual, Multi-Functionality, Multi-Granularity Text Embeddings.* arXiv:2402.03216, 2024. https://arxiv.org/abs/2402.03216

Dense, sparse and multi-vector retrieval in one multilingual model; licence still to verify.

Related: alternatives [Qwen3 Embedding], [nomic-embed].

Used in: methods-survey.md.

**[Jina-ColBERT-v2]** Rohan Jha et al. *Jina-ColBERT-v2: A General-Purpose Multilingual Late Interaction Retriever.* arXiv:2408.16672, 2024. https://arxiv.org/abs/2408.16672

Late interaction retriever; weights are CC BY-NC-4.0, so not usable here.

Related: late interaction, alternative to [BGE M3]'s multi-vector mode.

Used in: methods-survey.md.

**[Late chunking]** Michael Gunther et al. *Late Chunking: Contextual Chunk Embeddings Using Long-Context Embedding Models.* arXiv:2409.04701, 2024. https://arxiv.org/abs/2409.04701

Pool chunk embeddings after a long-context pass. Needs an 8K embedder and token-level output from the worker.

Related: applies to long-context embedders such as [nomic-embed].

Used in: methods-survey.md.

## 8. Evaluation

**[LoCoMo]** Adyasha Maharana et al. *Evaluating Very Long-Term Conversational Memory of LLM Agents.* arXiv:2402.17753, 2024. https://arxiv.org/abs/2402.17753

Long-conversation QA benchmark; cheap smoke test only, given a competitor's audit of its labels.

Related: used by [Chhikara et al. 2025] and [Rasmussen et al. 2025]; superseded for myllama by [LongMemEval].

Used in: methods-survey.md.

**[LongMemEval]** Di Wu et al. *LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory.* arXiv:2410.10813 (ICLR 2025). https://arxiv.org/abs/2410.10813

Five abilities including knowledge updates and temporal reasoning. Primary end-to-end memory test for M38.

Related: used by [Alake et al. 2026], [Rasmussen et al. 2025], [True Memory]; successor of [LoCoMo] for myllama.

Used in: methods-survey.md.

**[MemoryAgentBench]** Yuanzhe Hu et al. *Evaluating Memory in LLM Agents via Incremental Multi-Turn Interactions.* arXiv:2507.05257, 2025. https://arxiv.org/abs/2507.05257

Independent comparison of memory systems; FactConsolidation tests conflict resolution. Main independent evidence in the survey.

Related: independently tests [Chhikara et al. 2025], [Packer et al. 2023] and [HippoRAG 2].

Used in: methods-survey.md.

**[BEAM]** (authors not recorded in the notes) *BEAM: long-horizon memory benchmark (unverified).* arXiv:2510.27246 (ICLR 2026), seen in search summary (unverified). https://arxiv.org/abs/2510.27246

128K to 10M token conversations; too heavy for a local loop except short slices.

Related: used by [Alake et al. 2026].

Used in: methods-survey.md.

**[MemoryArena]** (authors not recorded in the notes) *MemoryArena (unverified).* arXiv:2602.16313 (ICML 2026), seen in search summary (unverified). https://arxiv.org/abs/2602.16313

Interdependent multi-session agentic tasks; heavy to run locally.

Related: surveyed in [Du 2026].

Used in: methods-survey.md.

**[RAGAS]** Shahul Es et al. *RAGAS: Automated Evaluation of Retrieval Augmented Generation.* arXiv:2309.15217, 2023. https://arxiv.org/abs/2309.15217

Reference-free RAG scoring; convenient but needs local-judge validation.

Related: compared by [ARES].

Used in: methods-survey.md.

**[ARES]** Jon Saad-Falcon et al. *ARES: An Automated Evaluation Framework for Retrieval-Augmented Generation Systems.* arXiv:2311.09476, 2023. https://arxiv.org/abs/2311.09476

Fine-tuned lightweight judges calibrated on a few hundred human labels; idea for the M31 eval.

Related: compares itself with [RAGAS].

Used in: methods-survey.md.

## 9. Cited through these papers (not read here)

The following are named in Du 2026 and are relevant to the design. They are listed so they can be
followed up; none were read for this work. Generative Agents, MemGPT and the LoCoMo, LongMemEval and
MemoryAgentBench benchmarks moved to their own entries above after the methods survey covered them.
- **Reflexion.** Shinn et al., 2023. Verbal post-mortems kept as memory.
- **ExpeL.** Zhao et al., 2024. Rules drawn from contrasting successful and failed runs.
- **MemoryBank.** Zhong et al., 2024. Decay on an Ebbinghaus-style curve.
- **ChatDB.** Hu et al., 2023. SQL as symbolic memory.
- **RET-LLM.** Sun et al., 2024. Triplets written at storage time.
- **AgeMem.** Memory operations learned with reinforcement learning.
- **MemBench.** Benchmark named in Du 2026.
