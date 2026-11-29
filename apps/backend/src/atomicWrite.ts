// Writing a file so readers never see it half-written: write a temporary file, then rename it.
import { renameSync, writeFileSync } from "node:fs";

export function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, path);
}
