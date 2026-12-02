// Problems in a YAML file, by line (ROAD.md M33): syntax errors, then what the file's schema says
// about its values, each placed at the line of the value (or of the nearest key above it that exists).
import { parseDocument, type Document } from "yaml";
import type { z } from "zod";

const lineOf = (text: string, offset: number) => text.slice(0, offset).split("\n").length;

function lineAt(doc: Document, text: string, path: PropertyKey[]): number | null {
  for (let n = path.length; n >= 0; n--) {
    const node = doc.getIn(path.slice(0, n) as Array<string | number>, true) as { range?: [number, number, number] } | undefined;
    if (node?.range) return lineOf(text, node.range[0]);
  }
  return null;
}

/** "line 4: mcpServers.notes.url: Invalid URL" and the like; [] when the file is fine. */
export function yamlProblems(text: string, schema?: z.ZodType): string[] {
  const doc = parseDocument(text);
  if (doc.errors.length) return doc.errors.map((e) => `line ${e.linePos?.[0]?.line ?? "?"}: ${e.message.split("\n")[0]}`);
  if (!schema) return [];
  const r = schema.safeParse(doc.toJS() ?? {});
  if (r.success) return [];
  return r.error.issues.map((i) => {
    const line = lineAt(doc, text, i.path);
    return `${line ? `line ${line}: ` : ""}${i.path.join(".") || "(file)"}: ${i.message}`;
  });
}
