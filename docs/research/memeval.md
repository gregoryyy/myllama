# Memory evaluation (M38): first run

The first measurement of agent memory (M37) against a long-context control, on 2026-11-30. The
harness is `apps/memeval` (`just memeval`); this note gives the results and what they mean for M39.

## Setup

- **Questions:** 30 from the LongMemEval oracle set (Wu et al. 2024): 15 knowledge-update (a fact that
  changed: which value is current) and 15 temporal-reasoning (dates, order, days between). The sample
  is fixed by seed "m38" and includes four abstention questions, where the right answer is that the
  history doesn't say. The oracle set keeps only the sessions that hold the evidence (one to six per
  question, a few thousand words), which favours memory: there is little to sift.
- **Models:** llama3.1:8b and qwen3.8:27b-mlx through Ollama, 32k context, effort off.
- **Conditions:** each question on a fresh myllama with an empty memory.
  - **memory:** the history replayed as real chats, one dated chat per session, with memory on; the
    model decides what to save. The question then comes in a new chat.
  - **context:** memory off, the whole history pasted into the question's message (the control).
  - **none:** memory off, the question alone (how much is guessed).
- **Scoring:** the model ends with "Confidence: N" (0–100). gemma4:31b-mlx judges each answer with
  LongMemEval's own yes/no prompts (temperature 0); verdicts were spot-checked by hand. ECE uses ten
  bins; Brier is the mean squared gap between confidence and correctness.

## Results

| Model | Condition | Accuracy | Mean confidence | ECE | Brier | Memory writes |
|---|---|---|---|---|---|---|
| llama3.1:8b | memory | 17% | 35% | 0.40 | 0.38 | 35 |
| llama3.1:8b | context | 57% | 88% | 0.45 | 0.41 | – |
| llama3.1:8b | none | 17% | 21% | 0.18 | 0.20 | – |
| qwen3.8:27b | memory | 30% | 37% | 0.29 | 0.24 | 58 |
| qwen3.8:27b | context | **93%** | 87% | **0.17** | **0.17** | – |
| qwen3.8:27b | none | 13% | 40% | 0.40 | 0.40 | – |

By type, qwen3.8 with memory got 47% of knowledge-update questions and 13% of temporal-reasoning
ones; with the history in context it got 93% of both. All four of qwen3.8's correct answers without
history are the abstention questions, so it never guessed a fact right; llama3.1 guessed four
"which came first" questions.

**Memory loses most of what context keeps.** For qwen3.8, memory recovers about a fifth of the gap
between no history (13%) and context (93%). The loss happens mostly while saving, not while recalling:

| qwen3.8, memory condition | Questions | Correct |
|---|---|---|
| saved something during the replay | 20 | 8 |
| saved nothing | 10 | 1 |

llama3.1 saved something in 10 of 30 questions and was right in 1 of those; four of its five
correct answers came with nothing saved (abstentions and guesses). Temporal reasoning suffers most,
probably because a saved fact doesn't carry the date of the chat it came from (see failure 2).

**Calibration:** qwen3.8 with context is well calibrated (26 answers at 90–100, 92% of them right).
With memory, confidence drops to a mean of 37%, which is honest about the lower accuracy but still
loose (ECE 0.29). llama3.1 is overconfident with context (88% stated, 57% right). Some answers state
"Confidence: 100" meaning "sure that I don't know"; LongMemEval counts that as wrong unless the
question is an abstention, which inflates ECE in the none condition.

## Failure modes seen

1. **Nothing saved.** The model answers the chat and moves on; the commonest failure for both models.
2. **Saved without the date (likely, not checked).** The test instances are deleted after each
   question, so the stored facts weren't inspected; the answers suggest facts land without the
   session date, so updates can't be ordered and day counts can't be made. The next run should keep
   the memory dump per question.
3. **Memory edited while answering.** qwen3.8 sometimes deleted a note it judged outdated, or saved a
   new one, in the answering turn; one answer said it had "just cleared that outdated note".
4. **Answer repeated.** 12 of qwen3.8's 30 memory answers contain a stray `</think>` followed by the
   answer again, after a tool round. One ran away: it repeated a paragraph 3,879 times over 2.2 hours
   (1 MB) before it stopped. Nothing in a chat stops a reply that only repeats itself. This
   happened only with tools on, never in the other conditions.
5. **Confidence on the wrong thing.** "Confidence: 100" for an "I don't know".

## Caveats

30 questions per model and condition is small: one answer is 3 percentage points, and a difference
under about 20 points is not significant. One seed, one judge, the oracle set rather than the full
haystack (`_s`, ~115k tokens, which wouldn't fit the 32k context control), and effort off throughout.

## What it means for M39 and later

- **Save on the system's side, not only by the model.** The model decides to save in a minority of
  chats; M39's extraction after each answer addresses failure 1 directly, and M38 is the check that it
  does.
- **Stamp every saved fact with the session date** (failure 2), so knowledge updates and temporal
  questions have something to work with.
- **Guard replies against repetition and endless length** (failure 4): a cap on output and a check
  for a repeating tail, in the round loop rather than per model. A `</think>` in visible text should
  be stripped.
- **Ask for confidence separately from abstention** (failure 5), e.g. "confidence that the answer is
  correct", so an honest "I don't know" isn't scored as a confident miss.

## Running it again

`just memeval --models ollama:llama3.1:8b,ollama:qwen3.8:27b-mlx --per-type 15` reproduces this run
(about seven hours, mostly qwen3.8 replaying chats). Results go to `.instances/memeval/run/`:
`answers.jsonl`, `judged.jsonl` and `report.md`; an interrupted run continues where it stopped. The
dataset is `longmemeval_oracle.json` in `~/.cache/longmemeval/`.
