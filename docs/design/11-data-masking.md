# 11. Data masking (pseudonymization)

Part of the [design](../DESIGN.md).

**Why:** Names and identifiers shouldn't leave the machine when a chat goes to an online provider.


Names in `~/.myllama/pseudonyms.yaml` (name, aliases, kind, a stable placeholder such as `PERSON_1`)
are replaced before text goes to a non-local provider, in chats where `pseudonymize` is on
(`conversations.pseudonymize`, migration v14; NULL takes `project.yaml` `pseudonymize`). Identifiers
found by pattern have their own switch, `mask` (`conversations.mask`, migration v16, which copied
`pseudonymize` to keep existing chats as they were; `project.yaml` `mask`); `privacyParts` combines
the two and `Pseudonyms.nameMap(parts)` builds the map for names, patterns or both. The code is in
`packages/privacy/src` (`pseudonyms.ts`, `masking.ts`, `nameFinder.ts`).

`pseudonyms.ts` compiles one case-insensitive, whole-word regex (longest form first) and a restorer
that maps `[PLACEHOLDER]` (brackets optional) back, holding back a streamed tail that may still become
one. `pseudonymizedChat` wraps a provider: request messages (and tool-call arguments in history)
are pseudonymized, text, thinking and search queries restored. It wraps the chat loop, deep research,
compaction and the claim check; `ctx.privacy(conv, providerId)` decides (a switch on, billing not
local, something to replace). Research jobs store the parts in their input, so a resumed job masks
the same way. Tool calls arrive with placeholders: local tools (`read_attachment`, `calculator`,
`library_search`, `load_skill`, `read_skill_file`) run with the names restored, web and MCP tools with
the placeholders (web search queries drop them), and results go back pseudonymized while the answer's
rows show real names. Names are suggested by a local model only (`POST /api/pseudonyms/suggest`, in
8k-character chunks, JSON reply, kept only when the name occurs in the text).

Listed names also match with a genitive s ("Annas" → `[PERSON_1]s`; capitalized names of three letters
or more). Titles are taken off people ("Herr Okonkwo" → "Okonkwo", "Dr. Ines Kraft" → "Ines Kraft")
and "Firma" off organizations, so the title stays readable in front of the placeholder.

**Pattern masking** (`masking.ts`) runs before names: emails, phone numbers (7–15 digits, not dates,
not the tail of an account number), IBANs (mod-97), card numbers (Luhn), optionally IPv4, and custom
regexes (`pseudonyms.yaml` `patterns:`). A value's key is normalized (phone digits with +, IBAN without
spaces, lower-case email) and its placeholder stored in `masked_values` (migration v15), so it stays
the same across chats; restoring looks any `PREFIX_n` up there. When placeholders were used, a system
note tells the model to use them as written.

**Name detection.** With a `NameFinder` set, a names map can `prepare(messages)`: `pseudonymizedChat`
awaits it before every call, so the chat loop, deep research, compaction and the claim check all get
it. The finder cuts each message into ~4k-character pieces, skips pieces it has seen (SHA-1, in
memory), and runs the engine: GLiNER in the py-worker (`POST /ner`, labels person, organization and
optionally location, threshold 0.5; the `ner` extra is only installed when `privacy.detectNames:
worker`, and the worker restarts when that changes) or a local model with the suggest prompt,
hardened against instructions in the text (the text is framed as data, the reply format comes after
it). `auto` uses GLiNER when the worker has it, else the smallest local chat model of 7–15B parameters
(llama3.2:3b took capitalized German nouns for names and was confused by instructions in the text;
llama3.1:8b got all four test texts right in 0.5–2 s).

Results are cleaned (real occurrences only, capitalized, no placeholders, no leading lower-case word
except particles such as "von"); aliases a model returns are dropped, and parts of known names
("Vogt" of "Petra Vogt", "Bau" of an ignored "Kesselring Bau") and genitive forms of them are skipped.
New names go to `found_names` (migration v20: name, kind, placeholder, status `auto | ignored`, the
chat, reviewed, engine) with the next placeholder free across the list and found names, and the
list's own new entries skip found placeholders too. Maps include found names with status `auto`;
restoring also looks placeholders up live, so a map made before a name was found still restores it. A
failure leaves the request masked by the list only and shows in Settings → Privacy. Events:
`names_found`. API: `GET /api/pseudonyms/found`, `PATCH` (status), `POST …/found/review`, `POST
…/found/list` (to the list, same placeholder), `DELETE`, `GET /api/pseudonyms/detection`. UI: a notice
above the composer for unreviewed names in the chat; a "Names found in chats" table in Settings →
Privacy with the engine choice and "also places".

GLiNER (`urchade/gliner_multi-v2.1`, ~50 ms per text on this Mac after a one-time model download)
keeps people from 0.3, places from 0.5 and organizations from 0.7: "Ada" in a sentence that also gave
instructions scored 0.35, "Schule" scored 0.63 as an organization, and nothing else on the test texts
(German, English, French, with and without names) scored below 0.5. On eleven test texts GLiNER and
llama3.1:8b found the same names; both missed a one-word company ("Ostwerk"); neither flagged anything
in texts without names.

**UI.** In the chat header the **Mask** menu holds both switches, **Names** and **Identifiers**, each
falling back to the project's default (the project's settings page sets `pseudonymize` and `mask` for
new chats); the button reads Mask, Names masked, IDs masked or Masked, and is highlighted only when an
online model is chosen and something would be replaced.

*Not covered:* images, and files an agent (Claude Code, Codex, Vibe) reads itself.
