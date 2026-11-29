# myllama

A local chat app for Ollama models, the Claude, Codex and Mistral plans you already pay for, the
Anthropic, OpenAI and Mistral APIs, and OpenAI-compatible servers. It runs on your computer and keeps
everything in `~/.myllama/`. Around the chat it adds projects, web search and deep research with
checked citations, a library of your own files, a canvas for documents, agents that work in a folder,
privacy masking for online models, and an account of what every answer cost.

![A chat in a project: the sidebar with projects and chats, an answer with numbered source chips, and the composer](docs/images/chat.png)

The [User Guide](docs/user-guide.md) describes what it does and how to use it.

## Goals

myllama is a product and an experiment in how software gets built ([IDEA.md](docs/IDEA.md)):

1. Find the most reliable way to build software with a minimum of human input for a maximum of control.
2. Judge vibe coding with Claude Code's unofficial "2.0" approach.
3. Compare it with an earlier, more structured approach: co-agent review and parallel pull requests.
4. Serve as input to OrgFab Gist and Gate, which distill a codebase and check it against its requirements.
5. Research small language models: how reliable they can be made, which memory and context keep
   them focused, and how relation structures are built from documents.

## First steps

You need Node 24 or newer, pnpm and [just](https://just.systems) (`brew install just`), and at least
one source of models:
- Ollama with a chat model pulled,
- an Anthropic, OpenAI or Mistral API key,
- an OpenAI-compatible server (LM Studio, vLLM, llama.cpp…),
- or a Claude, ChatGPT or Mistral plan through its own program (Claude Code, Codex, Vibe), added as an
  extension at your own risk.

```bash
just setup      # checks Node and pnpm, installs, lists the optional tools found
just dev        # server on 127.0.0.1:7331, UI on http://127.0.0.1:5173
```

myllama opens in your default browser, signed in. `just start` builds the UI once and serves
everything on http://127.0.0.1:7331 instead. Dictation needs whisper.cpp, and better PDF and Office
reading needs [uv](https://docs.astral.sh/uv/); `just setup` says what it found. Every setting is in
the [reference](docs/reference.md).

## Documents

| Document | What it holds |
|---|---|
| [User Guide](docs/user-guide.md) | what the app does and how to use it |
| [reference.md](docs/reference.md) | every setting, file and environment variable |
| [IDEA.md](docs/IDEA.md) | why myllama exists: the product, the research and the process |
| [DESIGN.md](docs/DESIGN.md) | how each capability works |
| [ARCH.md](docs/ARCH.md) | how it's built: stack, packages, configuration, API |
| [extensions.md](docs/extensions.md) | the extension mechanism and the extensions |
| [ROAD.md](docs/ROAD.md) | milestones built and planned |
| [RELEASE.md](docs/RELEASE.md) | what each version brought |
| [SEC.md](docs/SEC.md) | the threat model, protections and known gaps |
| [SDLC.md](docs/SDLC.md) | how it's developed, and the `just` commands |
| [GAPS.md](docs/GAPS.md), [research/](docs/research/README.md) | design questions; research notes |
| [static-analysis.md](docs/static-analysis.md) | the code's measured state per version |

## License

Apache-2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)). The optional extensions in `extensions/optional/` are
Apache-2.0 too, but the subscription providers drive the providers' own agents under those providers'
terms, and `pymupdf` installs PyMuPDF (AGPL-3.0) into the worker; both at your own risk. The Python
worker's own PDF engine is pdfplumber (MIT). `just licenses` lists the dependencies' licenses; [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) has them all.
