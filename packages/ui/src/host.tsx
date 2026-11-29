// Pieces of the app that extensions use but that stay in the app (they need its editor and caches):
// the app provides them when it starts, extensions render them from here.
import type { RawFile } from "@myllama/core";
import type { ComponentType } from "react";

export interface FileEditorProps {
  /** a file under ~/.myllama, relative to it */
  path: string;
  placeholder?: string;
  className?: string;
  onSaved?: (f: RawFile) => void;
  autoFocus?: boolean;
  foldFrontmatter?: boolean;
}

export interface HostComponents {
  FileEditor: ComponentType<FileEditorProps>;
}

let host: HostComponents | null = null;

export function provideHost(h: HostComponents): void {
  host = h;
}

/** The app's editor for a file in ~/.myllama (saves as you type, shows conflicts). */
export function FileEditor(p: FileEditorProps) {
  const C = host?.FileEditor;
  return C ? <C {...p} /> : null;
}
