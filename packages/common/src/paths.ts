// Where myllama keeps its files: ~/.myllama (MYLLAMA_HOME overrides) and its data folder. Imports
// nothing from myllama, so any module can use it without import cycles.
import { homedir } from "node:os";
import { join } from "node:path";

/** "~" or "~/…" → the user's home folder; any other path stays as it is (relative ones too). */
export function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

export const HOME = process.env.MYLLAMA_HOME ?? join(homedir(), ".myllama");
export const DATA_DIR = join(HOME, "data");
