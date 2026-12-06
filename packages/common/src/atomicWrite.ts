// Writing a file so readers never see it half-written: write a temporary file, then rename it. The
// temporary file is hidden (a leading dot) in the same folder, so folder watchers that look for the
// file's own name don't see it, and the rename stays on one file system.
import { renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** `mode` sets the file's permissions (0o600 for secrets); the rename keeps them. */
export function writeAtomic(path: string, text: string, o: { mode?: number } = {}): void {
  const tmp = join(dirname(path), `.${basename(path)}.tmp-${process.pid}-${Date.now()}`);
  writeFileSync(tmp, text, { encoding: "utf8", ...(o.mode === undefined ? {} : { mode: o.mode }) });
  renameSync(tmp, path);
}
