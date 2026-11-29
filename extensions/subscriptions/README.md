# Subscription providers (at your own risk)

These three extensions let myllama use a plan you already pay for through that provider's own agent on
this machine:

| Extension | Uses | Terms |
|---|---|---|
| `claude-code` | your Claude Code login (Claude plan) | [Anthropic](https://www.anthropic.com/legal/consumer-terms) |
| `codex` | your Codex CLI login (ChatGPT plan) | [OpenAI](https://openai.com/policies/terms-of-use/) |
| `vibe` | your Mistral Vibe login (Le Chat plan) | [Mistral](https://mistral.ai/terms) |

**They are not part of myllama's core and are off until you add them.** Each provider's terms decide
whether using a plan this way is allowed, and those terms changed several times in 2026 (Anthropic's
restrict using Claude plan credentials in other products). Using one is between you and that
provider. myllama's maintainers make no claim that it is allowed.

```bash
just extension add claude-code      # link it into ~/.myllama/extensions
just extension remove claude-code
```

After adding one and restarting, Settings → Providers shows its terms and asks you to accept them
before the provider runs. The acceptance is stored in `providers.yaml` (`termsAccepted`).

The API providers (Anthropic, OpenAI, Mistral, OpenAI-compatible) and Ollama are part of the core and
need no extension: you bring your own key.
