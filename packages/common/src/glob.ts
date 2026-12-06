// "*" wildcards in names (tool names in rules and guardrails): mcp__files__* matches every tool of
// that MCP server.

/**
 * A path glob ("**\/*.pdf", "drafts/**", "*.md") → a RegExp over paths relative to a root, with forward
 * slashes, ignoring case. `folders`: a glob without wildcards also matches everything inside it.
 */
export function globToRegExp(glob: string, o: { folders?: boolean } = {}): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const folder = o.folders && !/[*?]/.test(glob) ? "(?:/.*)?" : "";
  return new RegExp(`^${re}${folder}$`, "i");
}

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
