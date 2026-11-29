// Where myllama keeps its files: ~/.myllama (MYLLAMA_HOME overrides) and its data folder. Imports
// nothing from myllama, so any module can use it without import cycles.
import { homedir } from "node:os";
import { join } from "node:path";

export const HOME = process.env.MYLLAMA_HOME ?? join(homedir(), ".myllama");
export const DATA_DIR = join(HOME, "data");
