# 10. Tool runtime and MCP

Part of the [design](../DESIGN.md).

**Why:** Models act through tools; one runtime runs the built-in ones and those from MCP servers under the same rules.


- Built-in tools: `web_search`, `web_fetch`, `read_attachment`, `calculator` (a parser, not eval),
  `library_search`, `load_skill` and `read_skill_file`, plus document tools over library, project and
  attachments (`list_documents`, `outline`, `read_section`, `read_pages`). The tool code is in
  `packages/tools/src`. Canvas documents use the tag convention (§12.2), not tools. Project documents
  are pinned or @-mentioned (§12.3).
- The tool loop runs server-side (client tools) with a max-iterations cap and a per-tool approval
  policy: `auto`, `ask` (UI prompt), `deny`; policies live in `config.yaml` `tools:`. After 8 rounds
  the model gets one more turn with `tool_choice: none` and must answer.
- Adapters emit `tool_call` events and the provider's raw assistant turn (Anthropic thinking blocks,
  OpenAI reasoning items with `reasoning.encrypted_content`), which the loop sends back unchanged with
  the results. Later turns see a one-line note per call, not its result.
- `web_search` results are numbered into the answer's sources, so citation chips work.
- MCP client: `apps/backend/src/mcp.ts` uses `@modelcontextprotocol/sdk` (stdio and streamable HTTP).
  It reads `~/.myllama/mcp.yaml` (Claude Desktop's `mcpServers` shape plus `enabled`, `policy`,
  `timeout`, so configs can be copied over), starts enabled servers at boot, diffs on every change of
  the file, and re-lists tools on `tools/list_changed`. Tools are offered as `mcp__<server>__<tool>`
  (sanitized, at most 64 characters) when the composer selects `mcp:<server>`; their policy defaults
  to the server's `policy` (`ask`). Results are flattened to text (resources inline, images noted).
  Settings → MCP adds servers from a pasted Claude Desktop config.
  `apps/backend/test-fixtures/mcp-test-server.mjs` is a small stdio server used by the tests.
- **Resources and prompts (M32):** after connecting, the server's capabilities decide whether its
  resources (`resources/list`, at most 500) and prompts (`prompts/list`, at most 200) are read; both
  are re-read on their `list_changed` notifications. In the composer, `@` offers resources (and
  skills and @-mentionable project documents): a picked resource is read
  (`POST /api/mcp/:name/resources/attach`) and stored as an upload, so it is attached like a file. `/`
  at the start offers prompts as `/server:prompt`; one with arguments asks for them, then
  `POST /api/mcp/:name/prompts/:prompt` fills it in and its text replaces the message, to edit before
  sending.
- **Sampling (M32):** myllama declares the `sampling` capability. A `sampling/createMessage` request
  is answered only while one of that server's tools runs in a chat (`Running.active`): the chat's
  sampler (`chat/sampling.ts`) shows it as an `mcp_sampling` row with Allow, **Allow for this chat**
  (that server, that chat, until a restart) and Deny, then asks the chat's model, masked like the
  chat (`privacyChat`), with the server's system prompt, token limit and temperature, and returns the
  text. Images or audio in the request are noted, not passed on. Outside a tool call, or when
  declined, the server gets an error.
- **OAuth (M32):** an HTTP server without its own `Authorization` header gets the SDK's OAuth client
  (`mcpAuth.ts`, `oauth: false` turns it off). On 401 the SDK discovers the server's protected
  resource and authorization server, registers myllama as a client (dynamic registration) and hands
  over the authorization URL: Settings → MCP shows **Sign in**. The provider sends the browser to
  `/api/mcp/oauth/callback` (exempt from the launch token, since a cross-site redirect doesn't carry
  the SameSite cookie; it accepts only a state myllama issued, once, within 15 minutes), which
  finishes the PKCE exchange and starts the server. Client registration and tokens live in the
  secret store (`mcp-oauth-<hash>`); **Sign out** forgets them. Tested against the SDK's example
  server with its demo OAuth provider.
- **Skill scripts (M32, GAPS.md G13):** `run_skill_script {skill, script, args}` runs a file of an
  enabled skill (resolved inside its folder) in agent mode only, in the chat's folder, asking first,
  under `sandbox-exec` with a profile that allows everything but the network and writes outside the
  chat's folder and the temporary folders (`packages/agents/src/sandbox.ts`; Python, shell, Node and
  Ruby by extension; 120 s by default, at most 600). It is offered when the chat has a working folder
  and an enabled skill has scripts; `load_skill` says so. Tests check that a script can't write in
  the home folder or reach even a local server.

- **API tools (M18) and learned APIs (M46):** the `apis` extension turns OpenAPI 3 specs in
  `apis.yaml` into `api__<api>__<operation>` tools (`extensions/apis/server/apis.ts`). With web search on,
  its `offer_tools` hook adds `define_api`, `api_call`, `save_api` and `web_fetch`
  (`extensions/apis/server/learn.ts`): the model's draft is checked (`learnApi.ts`: names, paths and
  their parameters) and written as a small OpenAPI spec, so learned and hand-added APIs run the same
  way, as HTTP requests without code. `api_call` gets its approval from a `before_tool` verdict (ask
  for anything but GET and HEAD). A key is asked for through `ToolContext.askSecret`: the chat's
  `keyAsker` (`chat/keyRequest.ts`) adds an `api_key` row whose approval carries `secret`, the browser
  shows a key field, and `answerApproval` hands the value to the tool's `store` (the secret store) before
  saying yes; the model only learns whether a key was given. `save_api` keeps the operations that
  answered 2xx and proposes an `api` profile to the memory inbox through the `memoryInbox` contract;
  accepting it keeps an `api` thing with versioned values (base URL, spec, tested, docs) and a
  procedure item (a later version replaces it), and the `apiProfiles` contract tells the extension.
  From then on a message that names the API (`offer_tools` gets the message) gets its tools. A call
  answering 404, 405, 410 or 501 marks the operation stale, and the result tells the model to read the
  docs again and define a new version; the old spec goes to `apis/history/`.

*Not built:* `run_python`, `file_search`, `project_search`, a `deep_research` tool (research starts
from the composer instead), `create_document` / `update_document` / `save_to_project` as tools.
