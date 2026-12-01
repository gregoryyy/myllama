# 10. Source verification

Part of the [design](../DESIGN.md).

**Why:** You should see what an answer drew on and whether its citations hold up.


There is no behavior policy file and no router. The composer's switches decide what an answer may
draw on (web search, library, tools, research), and each answer records them (§6 "Answer details").
What exists for source verification:

- **Citation integrity** (deterministic, always on): `[n]` must point to a source given that turn;
  answers whose numbers don't match are shown without broken links.
- **Claim support**, on demand: a **Check citations** action on an answer
  (`packages/research/src/citationCheck.ts`). One model call per cited source judges each citing
  sentence supported / partial / unsupported / unclear with a quote, and a verdict whose quote isn't
  in the source is downgraded.
- Where the provider has native citations (Anthropic `citations` on document blocks, web search result
  citations), those serve as the source mapping.

*Not built:* a `behavior.yaml` policy (global, with per-project override in `project.yaml`); request
routing (`context` / `model` / `web` / `tools` / `auto` routes with prompt contracts, rules,
retrieval check and classifier, a route chip, "Retry with route", stored route decisions); checks for
quoted passages and for URLs, DOIs and arXiv ids in the text; reference existence (HEAD, Crossref,
OpenAlex); self-consistency sampling; the `annotate` / `repair` / `block` actions and verification
badges; usage statistics of kind `verify`. Starting points from the original plan, to be checked
for current state and license before adopting:

| Approach | What it does | Use here |
|---|---|---|
| SelfCheckGPT (`potsawee/selfcheckgpt`) | sample-consistency hallucination detection, no external sources | self-consistency check |
| FActScore (`shmsw25/FActScore`) | split into atomic facts, verify each against a knowledge source | claim splitting |
| SAFE / LongFact (`google-deepmind/long-form-factuality`) | per-fact verification with search | claim support with web |
| RARR (Gao et al., 2022) | research-and-revise: find evidence, then edit unsupported text | `repair` action |
| Chain-of-Verification (Dhuliawala et al., 2023) | model drafts verification questions, answers them independently, revises | `repair` action |
| ALCE (`princeton-nlp/ALCE`) | benchmark + metrics for citation recall/precision | eval set for citation checks |
| MiniCheck (`Liyan06/MiniCheck`), AlignScore, Vectara HHEM (`vectara/hallucination-leaderboard`) | small grounding / entailment models | local claim-support checker |
| RAGAS (`explodinggradients/ragas`), TruLens, DeepEval | faithfulness / groundedness metrics for RAG | offline evaluation of the whole pipeline |
| Self-RAG (`AkariAsai/self-rag`), Corrective RAG, Adaptive-RAG | retrieve-or-not decisions and retrieval quality gates | routing |
