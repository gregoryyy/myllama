# Research

myllama is also a research instrument for small language models (SLMs). The three questions it works
on are stated in [IDEA.md](../IDEA.md#2-the-research), and [ROAD.md](../ROAD.md) §6 says where each is
worked on:

1. **Q1:** how reliable and predictable SLMs can be made: fewer hallucinations on factual queries,
   and a confidence estimate for each answer. Methods act either a priori (memory and retrieval) or
   a posteriori (checks against ground truth and primary sources).
2. **Q2:** which memory and context structures give SLMs focused, precise instructions.
3. **Q3:** how relation structures are built from the documents in scope: ad hoc, steered by
   ontologies and knowledge graphs, and extended by annotation.

## Notes in this folder

| Document | Content | Questions |
|---|---|---|
| [memory-model.md](memory-model.md) | How agent memory should work, after Du 2026 and Oracle Agent Memory | Q1, Q2 |
| [methods-survey.md](methods-survey.md) | Methods, systems and papers 2023–2026 for memory, knowledge graphs, ontologies, annotation and retrieval, ranked by fit | Q1–Q3 |
| [agent-memory.md](agent-memory.md) | Plan and milestones of the agent-memory extension | Q1, Q2 |
| [estimates.md](estimates.md) | Milestone size estimates against actual build times with Claude Code, and a correction factor | – |
| [memeval.md](memeval.md) | First memory evaluation (M38): memory against long context on LongMemEval, with calibration | Q1, Q2 |
| [rageval.md](rageval.md) | Retrieval evaluation (M31): 30 questions over the docs, the fused search against two rerankers | Q1, Q3 |
| [memory-updates.md](memory-updates.md) | Updating agent memory from new facts and handling contradictions: systems, methods, benchmarks (2024–2026), with recommendations for M39 and later | Q1, Q2 |
| [literature.md](literature.md) | The papers, how they relate, and where each is used | Q1–Q3 |
| [pdf-extraction.md](pdf-extraction.md) | PDF text extraction engines | Q3 (input) |
| [open-source-licensing.md](open-source-licensing.md) | Licensing of the core and the extensions | — |
