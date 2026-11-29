// An extension's manifest (M34): the `myllama` field of its package.json.
//   "myllama": { "id": "voice", "title": "Voice", "api": 1, "server": "./server/index.ts", "web": "./web/index.tsx" }

/** The extension API version this build offers. An extension names the version it was written for. */
export const API_VERSION = 1;

export interface ExtensionManifest {
  /** lower-case letters, digits and -; the routes are mounted at /api/ext/<id> */
  id: string;
  title: string;
  description?: string;
  /** the API version it was written for */
  api: number;
  /** can be turned off (default true); a required one is always on */
  optional?: boolean;
  /** start order among extensions (lower first, default 100) */
  order?: number;
  /** the server part, relative to the package */
  server?: string;
  /** the browser part, relative to the package */
  web?: string;
}

/** The manifest in a package.json, or why it isn't usable. */
export function readManifest(pkg: unknown): ExtensionManifest | { error: string } {
  const m = (pkg as { myllama?: unknown } | null)?.myllama as Partial<ExtensionManifest> | undefined;
  if (!m || typeof m !== "object") return { error: "no myllama field in package.json" };
  if (typeof m.id !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(m.id)) return { error: "id must be lower-case letters, digits and -" };
  if (typeof m.title !== "string" || !m.title.trim()) return { error: "title is missing" };
  if (typeof m.api !== "number") return { error: "api (the extension API version) is missing" };
  if (m.api > API_VERSION) return { error: `written for extension API ${m.api}; this myllama offers ${API_VERSION}` };
  if (m.server !== undefined && typeof m.server !== "string") return { error: "server must be a path" };
  if (m.web !== undefined && typeof m.web !== "string") return { error: "web must be a path" };
  return { id: m.id, title: m.title.trim(), description: m.description, api: m.api, optional: m.optional !== false, order: typeof m.order === "number" ? m.order : 100, server: m.server, web: m.web };
}
