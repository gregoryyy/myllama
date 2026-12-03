# Security

The threat model for myllama and its protections. The protections below were checked against the
code in the M28 review (2026-12-04), area by area; the last section lists what it found, with a
severity and either the fix and its test or the entry in [GAPS.md](GAPS.md) G30 that keeps it open.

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
| Names and identifiers in chats | masked before online calls when a chat masks them (DESIGN.md §11) |
| Files on the machine | the library folders, agent working folders, uploads |
| Money | API spending, limited by budgets (DESIGN.md §3.6) |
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
| A web page calls the local API (cross-site requests, DNS rebinding) | loopback-only binding; requests with a non-local `Host` are refused; an `Origin` must be one of myllama's own ports (a page another program serves on localhost shares the cookie, not the right to use it); `/api` refuses what the browser marks as started by another site; request bodies are limited | ARCH.md §4 (`security.ts`) |
| Another program on this computer uses myllama's own API | the launch token (M26): `/api` answers only a browser signed in with it (an HttpOnly, SameSite=Strict cookie per port) or a request with the token; the token file is readable only by its owner and can be renewed. The server opens the sign-in link in the default browser at start and when the Sign in button asks: the caller never receives the token, and the link opens only on myllama's own UI ports. The links opened and printed carry a one-time code, not the token, since command lines and logs can be read by others | ARCH.md §4 (`launchToken.ts`) |
| An app given access to `/v1` does more than chat | `/v1` has only models and chat completions, each app needs its own key (kept as a hash, removable at once), requests get the project's masking and the budgets, usage is counted per app | DESIGN.md §1.7 |
| API keys leak to the browser or into files | keys stay in the Keychain; the browser never receives them after saving; files hold references | ARCH.md §3.2 |
| Chat content reveals people and identifiers to online providers | masking of listed and detected names, and of identifiers by pattern, with placeholders restored in answers | DESIGN.md §11 |
| Page fetching reaches internal services (SSRF) | `web_fetch` allows public http(s) addresses only, checks the address it connects to (DNS rebinding), re-checks redirects, limits size and time | DESIGN.md §6, `common/net.ts` |
| A model sends the chat's contents out in an address | `web_fetch` asks before an address no message, search result or page in the chat named | `toolRunner.ts` |
| A learned or added API reaches this Mac or the local network, or sends a key elsewhere | calls to local and private addresses ask, reads too, until allowed per API; a key stays with the origin it was saved for; redirects only on the same origin | ROAD.md M46, `apis.ts` |
| Prompt injection in fetched or uploaded text makes a model act | tool calls follow per-tool policies (auto, ask, deny); risky tools ask; rules can block calls; injected text has no authority over approvals | DESIGN.md §10, ROAD.md §2 M18 |
| An agent writes or runs things outside its folder | workspace tools resolve paths inside the chosen folder (links included, also ones that point nowhere yet); writes and commands ask first; guardrails deny folders, commands (every command in a line) and hosts; Codex runs in its sandbox | ROAD.md §3 M22, DESIGN.md §1.5 |
| Code that comes with a skill or that you add runs with your rights | skill scripts and a skill's rule commands run under `sandbox-exec`: no network, writes only in their folder and the temporary folders, no reading of keys and sign-ins, no starting other apps; rule commands and stdio MCP servers can run there too (`sandbox: true`) | `sandbox.ts` |
| An agent or goal runs up costs | per-answer budgets (tokens, time, money) and daily or monthly budgets | ROAD.md §3 M22, DESIGN.md §3.6 |
| Rendered model output runs scripts in the UI | Markdown is sanitized; SVG is shown as an image; HTML previews are sandboxed, their policy first in the page; the print view of a document allows no scripts; source links are web addresses only | DESIGN.md §2.6, §12.2 |
| A malformed upload exploits a parser | extraction runs in the separate Python worker when available | DESIGN.md §4 |
| Accidental exposure of secrets in the repository | no secrets in commits; test keys only in test instances | SDLC.md |
| A dependency with a known vulnerability | `just check` runs `pnpm audit` and `uv audit` (skipped without a network); overrides in `pnpm-workspace.yaml` | justfile |

## Known gaps

What the protections don't cover, as of the M28 review (the open findings are in GAPS.md G30):

- **A program running as the same user can read the launch token file** (`~/.myllama/data/launch-token`,
  mode 600) and so use `/api`; the token keeps out other users' programs, programs that only reach the
  port, and pages in the browser.
- **Any program that reaches the port can press Sign in** (`POST /api/session/open`): it can't get
  the token, but it can make the default browser open myllama, at most once every five seconds. A
  browser signed out with *Sign other browsers out* can sign in again the same way, if it's the
  default one: the renewal guards against programs, not against people at this computer.
- **Whatever can use `/api` can run commands**: the workspace pane runs your commands, and the
  editor writes `rules.yaml` and `mcp.yaml`. That is what the pane and the editor are for; the token
  and the Origin checks are what keep others out.
- **Codex can't ask before each command** in agent mode; its sandbox is the limit. Files Codex reads
  itself are not masked (Claude Code and Vibe read through myllama's masked tools, M30).
- **MCP servers and your own rule commands run with your rights** unless `sandbox: true` is set;
  agent commands you allow run as you, with the server's environment.
- **The sandbox allows reading** outside the places it hides, and talking to macOS services other
  than through `open` and its kind.
- **Guardrails match command text**: the shell can say a thing in ways no pattern foresees. Asking
  before a command is the protection; guardrails are the second line.
- **Masking can miss names** detection doesn't find; the names list is the guarantee.

## The M28 review

Severities: *high* (an injected text or another page can act as you without a click), *medium* (it
can with one ordinary click, or leaks data in a likely setup), *low* (needs an unusual setup or gives
little). High and medium findings are fixed; low ones are fixed where it was cheap, else kept in
GAPS.md G30.

| ID | Area | Severity | Finding | Outcome |
|---|---|---|---|---|
| S1 | API boundary | medium | A page another program serves on `localhost:<other port>` passed the Origin check and got the cookie (cookies on localhost ignore the port): a simple POST could add an MCP server | fixed: own ports only, `Sec-Fetch-Site` checked (`security.test.ts`) |
| S2 | API boundary | medium | The sign-in link with the token went on `open`'s command line and into the log | fixed: one-time codes; `just open` asks the server (`launchToken.test.ts`) |
| S3 | Masking | medium | ⌘K rewrite in a chat not created yet sent the text online unmasked | fixed: masked by the new chat's project and switches (`rewrite.test.ts`) |
| S4 | API boundary | low | No limit on request bodies | fixed: 250 MB of files, 25 MB otherwise (`security.test.ts`) |
| S5 | API boundary | low | An MCP server's sign-in link was shown whatever its scheme (`javascript:`) | fixed: web addresses only (`mcpAuth.test.ts`) |
| S6 | API boundary | low | Error messages from providers and SDKs are passed to the page as they are | open (G30) |
| S7 | API boundary | info | `security.ts` had no tests | fixed (`security.test.ts`) |
| S8 | Fetching | high | A learned API's draft could point a name with a stored key at another host; the key went there without asking | fixed: refused (`learn.test.ts`) |
| S9 | Fetching | high | API calls (learned or added) reached this Mac and the local network without asking, reads included | fixed: they ask, with **Always for this API** (`learn.test.ts`) |
| S10 | Fetching | medium | `web_fetch` ran by itself on any public address, so injected text could make a model send the chat out in a URL | fixed: asks for an address the chat didn't name (`toolRunner.test.ts`) |
| S11 | Fetching | medium | The address was checked, then resolved again to connect (DNS rebinding) | fixed: the connection's address is checked (`net.test.ts`) |
| S12 | Fetching | low | IPv4-mapped, NAT64, 6to4 and multicast IPv6, and 198.18/15 weren't seen as local | fixed (`net.test.ts`) |
| S13 | Fetching | low | API calls followed redirects anywhere and read bodies whole | fixed: same origin only, 5 MB (`learn.test.ts`) |
| S14 | Fetching | low | Calendar addresses were read whole; a published calendar's secret address sits in `calendar.yaml` | size fixed (20 MB); the address in the file stays open (G30) |
| S15 | Agent tools | medium | Command deny rules matched the whole line only: `echo; sudo …`, `env sudo`, a line break or `sh -c` got past them | fixed: every command in the line (`workspace.test.ts`) |
| S16 | Agent tools | medium | A skill's `rules.yaml` commands ran as you, without asking, once a model loaded the skill | fixed: always in the sandbox, no network (`rules.test.ts`) |
| S17 | Agent tools | medium | The skill sandbox could read keys and sign-ins, start `open` and `osascript`, and got the server's environment | fixed (`sandbox.test.ts`) |
| S18 | Agent tools | low | A link in the folder that points to a file not there yet could be written through, outside | fixed (`workspace.test.ts`) |
| S19 | Agent tools | low | Claude Code's path guardrail doesn't follow links, and Claude Code reads the folder's own `.claude/settings.json` (its hooks and allow rules) | open (G30) |
| S20 | Agent tools | low | Agent commands and your own rule commands get the server's whole environment | open (G30); sandboxed ones get a minimal one |
| S21 | Rendering | high | The print view of a document was served as a page on myllama's address: a script in a model's document ran with your sign-in | fixed: a policy with no scripts (`documentRoutes.test.ts`) |
| S22 | Rendering | medium | The HTML preview's policy was put where a `<head>` seemed to be, which a page could place after its script | fixed: always first (`DocPreview.test.ts`) |
| S23 | Rendering | low | Images in answers under `/api/files/` loaded by themselves (a GET to any `/api` path) | fixed: only uploaded files |
| S24 | Rendering | low | Source links weren't checked for their scheme | fixed (`marks.test.ts`) |
| S25 | Rendering | low | The UI itself has no Content-Security-Policy | open (G30) |
| S26 | Uploads | low | No limits on decompressed size or page count; the worker has no resource limits; fallback parsers run in the server | open (G30) |
| S27 | Masking | low | A placeholder the model guesses is restored in the answer you see | accepted: nothing leaves the Mac |
| S28 | Masking | info | Tool descriptions aren't masked; embeddings go to the Ollama address configured, even a remote one | open (G30) |
| S29 | Dependencies | critical (Windows only), moderate, low | cross-spawn (via the MCP SDK), postcss-selector-parser, KaTeX; soupsieve in the worker for Python before 3.11.5 | fixed: overrides, worker needs Python 3.12; audits in `just check` |
