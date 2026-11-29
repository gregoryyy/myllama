---
name: unslop
description: Writing rules for myllama's Markdown (README, docs/, release notes, commit messages) that keep out the patterns of generated text, above all headings shaped like "LABEL: tagline" or "Topic: catchy summary". Use before writing or editing any document or heading in this repo, and run `just unslop` after.
---

# unslop

Generated text has recognisable habits. In myllama's documents they cost the reader time and make the
documents look like no one decided what they say. These rules apply to everything in `README.md`,
`docs/`, release notes, GAPS entries and commit messages.

## Headings

A heading is a **plain name** for what the section contains, or a short **question** when the
section answers one. It is not a slogan, a teaser or a summary.

| Don't | Do |
|---|---|
| `# IDEA: what myllama is for` | `# Idea and purpose of myllama` |
| `## The product: one window for every model, with the user in control` | `## The product` (the first sentence carries the point) |
| `## 2. Structure: a modular monolith` | `## 2. The modular monolith` |
| `### G21 Masking: the list or detection` | `### G21 Masking by list or by detection` |
| `### The v0.5 line: a structure the next milestones build on` | `### The v0.5 line` |

- **No "label: tagline".** If a heading needs a colon, it is two things; keep the name, and put the
  rest in the first sentence.
- **No all-caps labels** in front of a title (`IDEA:`, `NOTE:`); the file name already says what it is.
- **No exclamation marks, no puns, no questions the section doesn't answer.**
- **Numbers stay.** Section numbers (`§6.2`) and IDs (`G21`, `M27`) are referenced from code and other
  documents; rename the words, never the numbers.
- Release headings keep their form `## vX.Y.Z — what it brought`, with a plain description after the
  dash.
- Exception: titles the owner chose on purpose (`# Myllama: User Guide`) are allowed in
  `utils/unslop.mjs`'s `ALLOWED` list. Add to it only on the owner's word.

## Sentences

- **Say the thing.** Lead with the point: the answer, the decision, the number. No warm-up ("In
  today's world…", "It's worth noting that…"), no recap at the end ("In conclusion…", "Key
  takeaways").
- **Specifics, not adjectives.** "Answers in 0.5–2 s" over "fast"; "4 import cycles → 0" over "much
  cleaner". Drop praise words that carry no fact: *seamless, robust, powerful, cutting-edge,
  effortless, best-in-class, world-class*.
- **Plain verbs.** *use* not *leverage*, *look at* not *delve into*, *let* not *empower*, *improve*
  not *elevate* or *supercharge*.
- **Short sentences,** one idea each; short paragraphs.
- **No rhetorical triplets or contrasts** for effect ("not just X, but Y"; "fast, reliable and
  secure") unless all three are true and needed.
- **State limits plainly.** What isn't built or wasn't checked goes in a plain sentence or a
  "*Not built:*" line, not softened.

## Check

```bash
just unslop            # README.md and docs/*.md
just unslop docs/IDEA.md
```

`utils/unslop.mjs` flags "label: tagline" and all-caps-label headings, headings ending in "!", and the
stock phrases listed in it. It can't judge everything above: read the text once more as the reader
would before committing.
