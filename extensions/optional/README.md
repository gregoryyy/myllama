# Optional extensions (at your own risk)

These extensions are part of the repository but not of myllama's core: they are off until you add
them, and each one names whose terms or license apply. Using one is your choice.

| Extension | What it does | Whose terms apply |
|---|---|---|
| `claude-code` | Claude through your Claude Code login (Claude plan) | [Anthropic](https://www.anthropic.com/legal/consumer-terms) |
| `codex` | Codex through your Codex CLI login (ChatGPT plan) | [OpenAI](https://openai.com/policies/terms-of-use/) |
| `vibe` | Mistral through your Vibe login (Le Chat plan) | [Mistral](https://mistral.ai/terms) |
| `pymupdf` | PyMuPDF as the worker's PDF engine instead of pdfplumber | [AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html) (PyMuPDF) |

**The subscription providers:** each provider's terms decide whether using a plan this way is
allowed, and those terms changed several times in 2026 (Anthropic's restrict using Claude plan
credentials in other products). Using one is between you and that provider; myllama's maintainers
make no claim that it is allowed.

**PyMuPDF:** faster than pdfplumber and better at headings, but licensed under the AGPL-3.0 (or a paid
license from Artifex). The extension has the worker install it; its license then applies to your
installation. myllama's own code stays Apache-2.0.

```bash
just extension add claude-code      # link it into ~/.myllama/extensions
just extension remove claude-code
```

After adding one and restarting, Settings → Providers (for the providers) or Settings → Services
lists it. The providers ask you to accept their terms before they run; the acceptance is stored in
`providers.yaml` (`termsAccepted`).

The API providers (Anthropic, OpenAI, Mistral, OpenAI-compatible) and Ollama are part of the core and
need no extension: you bring your own key.
