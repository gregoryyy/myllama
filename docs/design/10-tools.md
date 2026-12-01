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

*Not built:* `run_python`, `file_search`, `project_search`, a `deep_research` tool (research starts
from the composer instead), `create_document` / `update_document` / `save_to_project` as tools.
