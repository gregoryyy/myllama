# Retrieval evaluation (M31): rerankers over the library search

The library search (DESIGN.md §5) fuses keyword (BM25) and meaning (vector) ranks. M31 adds a
cross-encoder that rereads the best fused passages. This note measures whether it helps, and which
of two multilingual rerankers to use. The harness is `apps/rageval` (`just rageval`), 2026-12-02.

## Setup

- **Library:** myllama's own `docs/` folder at the tag v0.8.0 (34 Markdown files, ~90k words),
  extracted from git so the answers don't move as the docs change. Indexed the usual way: ~800-token
  heading-aware passages, qwen3-embedding:0.6b through Ollama.
- **Questions:** 30 written for the set (`apps/rageval/src/questions.json`): 10 that share their key
  words with the answer, 12 paraphrased, 8 hard (several sections look related, one answers); 4 in
  German against the English docs. Each names its gold section (file, heading, and a verbatim quote
  checked against the text).
- **Scoring:** a hit is right when it is in the gold file and holds the quote or sits under the gold
  heading. Right at 1, right in the top 5, and mean reciprocal rank over the first 10 hits.
- **Rerankers** (Apache-2.0, multilingual, in the Python worker through sentence-transformers):
  `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` (471 MB) and `BAAI/bge-reranker-v2-m3` (2.27 GB),
  reading the best 30 fused passages, on an Apple Silicon GPU (MPS).

## Results

First, through the running app, each passage cut at the reranker's 512 tokens:

| Condition | Right at 1 | Right in top 5 | MRR | per query |
|---|---|---|---|---|
| fused (no reranker) | 43% | 80% | 0.57 | 0.05 s |
| mmarco-mMiniLMv2, first 512 tokens | 37% | 77% | 0.51 | 0.45 s |
| bge-reranker-v2-m3, first 512 tokens | 50% | 80% | 0.61 | 3.5 s |

The large model put more right passages first, but no more in the top five, and both lost questions
whose answer sits late in a passage (~800 tokens): the cut hid it. So the 30 fused candidates of each
question were saved and the rerankers tried on them directly:

| Reranker on the same 30 candidates | Right at 1 | Right in top 5 | MRR | per query |
|---|---|---|---|---|
| bge, 512 tokens, full precision | 50% | 80% | 0.61 | 3.4 s |
| bge, 512 tokens, half precision | 50% | 80% | 0.61 | 1.2 s |
| bge, 1024 tokens, half precision | 53% | 93% | 0.70 | 2.4 s |
| **bge, windows of 220 words, half precision** | 63% | **93%** | **0.78** | 3.2 s |
| bge, windows, best 20 candidates | 63% | 90% | 0.76 | 2.5 s |
| bge, windows, best 15 candidates | 67% | 87% | 0.76 | 2.3 s |
| **mmarco, windows, half precision** | **67%** | 90% | 0.77 | **0.7 s** |
| any of the above blended with the fused rank (RRF) | lower | lower | lower | – |

Windows (220 words, overlapping by 50, each headed by the passage's title and heading) let the
reranker read the whole passage; a passage scores its best window. Half precision changed no ranking
and ran three times faster. Blending the reranker's order with the fused order undid most of the
gain.

**Through the app with the final code** (the worker reading windows in half precision), the same 30
questions, 2026-12-02 (the GPU was also answering a chat, so the time is high):

| Condition | Right at 1 | Right in top 5 | MRR | per query |
|---|---|---|---|---|
| fused (no reranker) | 43% | 77% | 0.56 | 0.06 s |
| **mmarco-mMiniLMv2, windows** | **63%** | **87%** | **0.74** | 0.9 s |

The hard questions gained most: all 8 in the top five (6 before), 6 of them first. Within one question
of the trial on saved candidates; the fused baseline lost one question to the 31 files indexed this
time (34 before: the index reads Markdown only).

**Chosen:** mmarco-mMiniLMv2 with windows in half precision, the default. It is within one question of
bge on every measure at a fifth of the time. bge stays a choice (Settings → Library → Reranker).

## Caveats

- 30 questions: one question is 3 points. The difference between the two rerankers with windows is
  noise; the difference from the fused order (80% → 90–93% in the top five, 43% → 63–67% at 1) is not.
- The second table reranks saved candidates in a script with the same windows, labels and precision
  as the worker; the third is the full run through the app, which agrees within a question.
- One library, in English, about software. The German questions (4) were too few to say more than
  that cross-language retrieval works for both.
- Two paraphrased questions are missed by every condition (q12, q18): their words and the answer's
  differ and the fused candidates don't include the section. That is a recall problem for the
  embedding model, not the reranker.

## Running it again

```
just rageval                        # fused and mmarco, through a throwaway myllama (add bge with --rerank)
just rageval --rerank off,BAAI/bge-reranker-v2-m3 --ref v0.8.1
just rageval --dump --rerank off    # also save each question's 30 fused candidates
```

The report goes to `.instances/rageval/run/report.md`. Needs Ollama with qwen3-embedding:0.6b and the
worker's `rerank` extra (PyTorch; the models download on first use).
