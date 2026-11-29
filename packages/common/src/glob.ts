// "*" wildcards in names (tool names in rules and guardrails): mcp__files__* matches every tool of
// that MCP server.

export function globMatch(glob: string, name: string): boolean {
  const re = new RegExp(`^${glob.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return re.test(name);
}
