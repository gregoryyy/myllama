// "*" wildcards in names (tool names in rules and guardrails): mcp__files__* matches every tool of
// that MCP server.

export function globMatch(glob: string, name: string): boolean {
  // "s": a * also spans line breaks (a command over two lines is still matched, M28)
  const re = new RegExp(
    `^${glob
      .split("*")
      .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    "s",
  );
  return re.test(name);
}
