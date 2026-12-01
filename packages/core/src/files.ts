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
}

export interface FileVersion {
  id: number;
  ts: string;
  hash: string;
  size: number;
}
