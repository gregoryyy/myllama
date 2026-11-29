// Small helpers for the YAML files in ~/.myllama that the app edits (comments are kept) and watches.
import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import { parseDocument, type Document } from "yaml";
import { writeAtomic } from "./atomicWrite.ts";

/** Change a YAML file in place, keeping comments; `initial` is used when the file doesn't exist yet. */
export function editYaml(file: string, initial: string, change: (doc: Document) => void): void {
  const doc = parseDocument(existsSync(file) ? readFileSync(file, "utf8") : initial);
  change(doc);
  writeAtomic(file, doc.toString());
}

/** The file's contents as plain data (null when it doesn't exist); throws on a YAML error. */
export function readYaml(file: string): unknown {
  if (!existsSync(file)) return null;
  const doc = parseDocument(readFileSync(file, "utf8"));
  if (doc.errors.length) throw new Error(doc.errors[0]!.message);
  return doc.toJS();
}

/** Call `onChange` (debounced) when the file changes, is created or removed. Returns the watcher. */
export function watchFile(file: string, onChange: () => void, delayMs = 250): FSWatcher | null {
  const dir = dirname(file);
  if (!existsSync(dir)) return null;
  const name = basename(file);
  let t: NodeJS.Timeout | null = null;
  return watch(dir, { persistent: false }, (_e, f) => {
    if (f && String(f) !== name) return;
    if (t) clearTimeout(t);
    t = setTimeout(onChange, delayMs);
  });
}
