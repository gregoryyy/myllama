# Publishing myllama as open source

Research note, 29 November 2026. Target license: **MIT or Apache-2.0.** What the repository needs
before it can be published under either.

## Checked so far

- **Secrets:** none in the 402 tracked files or in the git history (Anthropic, OpenAI, AWS and
  GitHub key patterns, private keys). API keys live in the macOS Keychain, not in files.
- **Personal data:** none in the code. The user-guide screenshots show demo data from test
  instances (two were checked by eye; the others should be too).
- **Copied code:** `utils/pdf/` comes from the owner's lakeshore repository, and `utils/pdf/style.css`
  is adapted from the OrgFab repository; both are the owner's own.
- **Commit author:** the owner's name with a local machine address.

## Dependencies

Of about 470 npm packages, about 455 are MIT, ISC, Apache-2.0 or BSD. The rest:

| Dependency | License | Consequence |
|---|---|---|
| `@anthropic-ai/claude-agent-sdk` | Anthropic's own terms | Not open source. May be declared as a dependency that users install; must not be copied into the repository. See the subscription providers below. |
| PyMuPDF via `pymupdf4llm` (Python worker) | AGPL-3.0 | Incompatible with publishing the worker under MIT or Apache-2.0. The worker is optional and a separate process, but the clean fix is to replace it ([pdf-extraction.md](pdf-extraction.md)). |
| `jszip`, `elkjs`, `dompurify` | dual (MIT or GPL, EPL or GPL, MPL or Apache) | Use them under the permissive option. |
| `lightningcss` | MPL-2.0 | Build tool, file-level copyleft; no effect on myllama's license. |
| `khroma` (through Mermaid) | none declared | Check upstream; Mermaid itself is MIT and ships it. |
| `sqlite-vec` | MIT or Apache-2.0 | Fine. |

Python worker, besides PyMuPDF: FastAPI and uvicorn (MIT/BSD), MarkItDown (MIT), GLiNER (Apache-2.0),
Kokoro (`kokoro-onnx` MIT; check the model weights' license), ocrmac (MIT).

Models downloaded at runtime (GLiNER, Kokoro, whisper) are not part of the repository; their licenses
bind the user who downloads them, but the README should name them.

## Subscription providers

Driving the user's own plan through a local agent is where the providers' terms matter, not the code's
license.

- **ChatGPT plans (Codex):** OpenAI supports "Sign in with ChatGPT" in third-party developer tools
  (OpenCode, Cline, Zed and others); turning one plan into shared API traffic is not supported.
  myllama runs the user's own Codex CLI login, the conservative case.
- **Claude plans (Claude Code):** in February 2026 Anthropic's terms were reported to bar using Free,
  Pro or Max credentials in other products, the Agent SDK included, and to direct developers to API
  keys; tools such as OpenClaw lost subscription access on 4 April 2026. Anthropic's Claude Code lead
  later called it a documentation change that left the Agent SDK with Max unchanged. Other tools
  responded by dropping Claude-plan plugins (OpenCode 1.3.0) or by calling the user's installed
  `claude` CLI (Cline).
- **Mistral Vibe:** not researched yet.

Sources are secondary reports, not the providers' own policy text:
[WinBuzzer](https://winbuzzer.com/2026/02/19/anthropic-bans-claude-subscription-oauth-in-third-party-apps-xcxwbn/),
[The New Stack](https://thenewstack.io/anthropic-agent-sdk-confusion/),
[TechRadar](https://www.techradar.com/pro/bad-news-claude-users-anthropic-says-youll-need-to-pay-to-use-openclaw-now),
[Dbggr](https://dbggr.dev/articles/claude-chatgpt-subscription-coding-tools/),
[daily.dev](https://daily.dev/posts/openai-makes-sign-in-with-chatgpt-a-way-to-use-your-subscription-in-third-party-developer-tools-7ewaoo6ze).

API providers (Anthropic, OpenAI, Mistral, OpenAI-compatible) are unproblematic: each user brings their
own key and is bound by the provider's terms, as in Jan, Open WebUI, LibreChat and AnythingLLM.

## Requirements before publishing

1. ~~A `LICENSE` file and the license fields~~: done. **Apache-2.0** was chosen (2026-11-29) for its
   patent grant, its contribution terms and its trademark clause; `LICENSE`, `NOTICE`, and
   `"license": "Apache-2.0"` in every `package.json` and in the worker's `pyproject.toml`.
2. ~~PyMuPDF replaced~~: done. pdfplumber is the worker's engine; PyMuPDF is an optional extension
   (`extensions/optional/pymupdf`) the user adds at their own choice.
3. ~~The subscription providers decided~~: done in M35. They are extensions in
   `extensions/optional/`, off until the user adds them, with the provider's terms shown and
   accepted at the user's own risk; the core no longer depends on either SDK.
4. The remaining screenshots and the two worker test PDFs checked for content the owner may not
   publish.
5. The OrgFab references in README, IDEA.md and SDLC.md kept or removed, as the owner decides.
6. ~~A third-party notice~~: done, THIRD-PARTY-NOTICES.md. A notice listing the dependencies' licenses: `just licenses --notice > THIRD-PARTY-NOTICES.md`
   (`just licenses` lists the ones to check; the subscription extensions' packages are listed apart).
7. The primary policy text of Anthropic, OpenAI and Mistral read before publishing; the reports
   above changed several times in 2026.
