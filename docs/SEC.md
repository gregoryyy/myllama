# Security

The threat model for myllama and the protections it is designed with. This is an outline: it
describes the design as documented in [ARCH.md](ARCH.md) and [DESIGN.md](DESIGN.md), **not a review
of the code**. No protection listed here has been checked against the implementation for this
document; the review is still to be done (last section).

## Scope and assumptions

- One person on one Mac. The server listens on `127.0.0.1` only; there are no accounts.
- The person trusts their own machine, their `~/.myllama/` files and the programs they install (Ollama,
  Claude Code, Codex, Vibe, MCP servers they add).
- Online providers (Anthropic, OpenAI, Mistral, the subscriptions) see what is sent to them; masking
  limits what that is, but they are trusted with the rest.
- Anything a model reads from outside (web pages, uploaded files, library documents, tool and MCP
  results) is untrusted.

## What needs protecting

| Asset | Where it lives |
|---|---|
| API keys and tokens | macOS Keychain (service "myllama"); config files hold references only |
| Chats, documents, memory, usage | `~/.myllama/data/myllama.db` and files under `~/.myllama/` |
| Names and identifiers in chats | masked before online calls when a chat masks them (DESIGN.md §5.5a) |
| Files on the machine | the library folders, agent working folders, uploads |
| Money | API spending, limited by budgets (DESIGN.md §6.6) |
| The machine itself | commands run by agents and by rules; local services |

## Trust boundaries

1. **Browser ↔ server.** Other web pages open in the same browser can send requests to
   `127.0.0.1:7331`.
1a. **Other programs ↔ server.** Any program on this computer can reach `127.0.0.1:7331`: myllama's
   own API (`/api`) and the OpenAI-compatible API for other apps (`/v1`, M26).
2. **Server ↔ online providers.** Chat content leaves the machine.
3. **Model output ↔ tools.** A model, possibly steered by injected text, asks to fetch pages, read
   files, run commands or call MCP and API tools.
4. **Untrusted content ↔ the context.** Web pages, uploads and library files become part of a prompt.
5. **Server ↔ local processes.** The Python worker, whisper.cpp, Ollama, the agent CLIs and MCP
   servers run as the user.
6. **Dependencies.** About 600 npm packages and the Python worker's packages run with the server's
   rights.

## Threats and designed protections

| Threat | Designed protection | Where |
|---|---|---|
| A web page calls the local API (cross-site requests, DNS rebinding) | loopback-only binding; requests with a non-local `Host` or a foreign `Origin` are refused | ARCH.md §4 (`security.ts`) |
| Another program on this computer uses myllama's own API | the launch token (M26): `/api` answers only a browser signed in with it (an HttpOnly, SameSite=Strict cookie per port) or a request with the token; the token file is readable only by its owner and can be renewed. The server opens the sign-in link in the default browser at start and when the Sign in button asks: the caller never receives the token, and the link opens only on myllama's own UI ports | ARCH.md §4 (`launchToken.ts`) |
| An app given access to `/v1` does more than chat | `/v1` has only models and chat completions, each app needs its own key (kept as a hash, removable at once), requests get the project's masking and the budgets, usage is counted per app | DESIGN.md §3.7 |
| API keys leak to the browser or into files | keys stay in the Keychain; the browser never receives them after saving; files hold references | ARCH.md §3.2 |
| Chat content reveals people and identifiers to online providers | masking of listed and detected names, and of identifiers by pattern, with placeholders restored in answers | DESIGN.md §5.5a |
| Page fetching reaches internal services (SSRF) | `web_fetch` allows public http(s) addresses only, re-checks redirects, limits size and time | DESIGN.md §5.2 |
| Prompt injection in fetched or uploaded text makes a model act | tool calls follow per-tool policies (auto, ask, deny); risky tools ask; rules can block calls; injected text has no authority over approvals | DESIGN.md §5.5, ROAD.md §2 M18 |
| An agent writes or runs things outside its folder | workspace tools resolve paths inside the chosen folder; writes and commands ask first; guardrails deny folders, commands and hosts; Codex runs in its sandbox | ROAD.md §3 M22, DESIGN.md §3.5 |
| An agent or goal runs up costs | per-answer budgets (tokens, time, money) and daily or monthly budgets | ROAD.md §3 M22, DESIGN.md §6.6 |
| Rendered model output runs scripts in the UI | Markdown is sanitized; SVG is shown as an image; HTML previews are sandboxed | DESIGN.md §4.6, §7.2 |
| A malformed upload exploits a parser | extraction runs in the separate Python worker when available | DESIGN.md §5.1 |
| Accidental exposure of secrets in the repository | no secrets in commits; test keys only in test instances | SDLC.md |

## Known gaps

From the design documents, without a code review:

- **A program running as the same user can read the launch token file** (`~/.myllama/data/launch-token`,
  mode 600) and so use `/api`; the token keeps out other users' programs, programs that only reach the
  port, and pages in the browser.
- **Any program that reaches the port can press Sign in** (`POST /api/session/open`): it can't get
  the token, but it can make the default browser open myllama, at most once every five seconds. A
  browser signed out with *Sign other browsers out* can sign in again the same way, if it's the
  default one: the renewal guards against programs, not against people at this computer.
- **Files an agent reads itself are not masked** (Claude Code, Codex and Vibe read files directly).
- **Codex and Vibe can't ask before each command** in agent mode; their sandboxes are the limit.
- **MCP servers and rule commands run with the user's rights**; myllama doesn't sandbox them.
- **Images are not masked.**
- **Masking can miss names** detection doesn't find; the names list is the guarantee.
- **No dependency auditing** is part of the checks.

## Review still to do

A review would go area by area through the code: confirm each designed protection exists and is
tested, look for missing checks at each trust boundary, and record findings with a severity and a fix
or a GAPS.md entry. Suggested order: the API boundary (`security.ts`, routes), page fetching, agent
tools and guardrails, masking, rendering, uploads, then dependencies.
