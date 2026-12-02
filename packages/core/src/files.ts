// Files editable in the app (DESIGN.md §12.1).

// ---------- editable files (DESIGN.md §12.1) ----------

export interface RawFile {
  /** relative to the myllama home */
  path: string;
  text: string;
  /** sha256 of the text; send back as baseHash to detect concurrent edits */
  hash: string;
  exists: boolean;
  mtime?: string;
  /** a YAML file's problems after saving, by line (M33): it is saved anyway, so typing isn't blocked */
  problems?: string[];
}

export interface FileVersion {
  id: number;
  ts: string;
  hash: string;
  size: number;
}
