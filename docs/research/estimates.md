# Estimated and actual milestone times

The Size column in [ROAD.md](../ROAD.md) gives each milestone's size in working days or weeks. This
note compares those sizes with how long the built milestones took with Claude Code, and derives a
correction factor. The sizes themselves stay as they are.

## What the sizes assume

ROAD.md doesn't state a basis. The sizes read as the time one experienced developer would need,
in 8-hour working days (a week is five). That covers design, coding, debugging, tests, docs, and
reading up on unfamiliar parts (Pyodide, GLiNER, Cytoscape, SKOS). Claude Code removes most of that
time: reading up, typing and boilerplate come close to free, and most tests run in seconds.

## Data

Actual times are the gaps between release timestamps in [RELEASE.md](../RELEASE.md), checked against
commit times (2026-11-27 to 2026-12-01). "Hours" converts the middle of the estimate at 8 h a day.

| Milestone | Estimate | ≈ hours | Actual (session time) | Ratio |
|---|---|---|---|---|
| M14 research questions | ~1 day | 8 | ~40 min | ~12× |
| M20 modular core | 3–5 days | 32 | ~50 min | ~40× |
| M22 agent workspace | 2–4 weeks | 120 | ~4.5 h | ~27× |
| M24 conversation mode | 3–5 days | 32 | ~1.3 h | ~25× |
| M19 notebooks (v1) | 3–5 days | 32 | ~1 h | ~30× |
| M25 GGUF and audio (without images) | 1–2 weeks | 60 | ~45 min | ~80× |
| M26 OpenAI-compatible endpoint | 3–4 days | 28 | ~1.3 h | ~21× |
| M38 memory evaluation | ~1 week | 40 | ~2 h build, plus ~8 h unattended run | ~20× (4× with the run) |
| M15 knowledge graph | 2–3 weeks | 100 | ~3 h, with a 20-minute test extraction | ~33× |

The median is about 25×, with a spread of roughly 12× to 80×.

## Caveats

- Several sessions often ran at once, so some gaps between releases are shorter than the work
  behind them.
- Gaps that include a night (M23), or hours of waiting for the owner's review, are left out.
- The actual times are session time, not the owner's time. They include waiting for reviews and
  live tests.
- Nine milestones are a small sample, and all were built in one setup.

## Correction factor

Expect about **1/25 of the size in session time**: about 20 minutes per estimated working day. So
"3–5 days" is about 1–1.5 hours, and "2–3 weeks" about 3–4 hours.

The factor doesn't apply to:
- **Machine time:** model runs, extraction and evaluation runs (M15's 20 minutes, M38's 8 hours).
- **The owner's steps:** decisions, reviews, merges, and live checks on real accounts (M29).

Add those on top.
