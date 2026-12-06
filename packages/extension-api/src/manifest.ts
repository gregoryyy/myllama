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
  /**
   * Set for an extension used at the user's own risk (M35): whose service it uses, where its terms
   * are and what the extension needs. myllama shows this and asks the user to accept it first.
   */
  risk?: ExtensionRisk;
}

export interface ExtensionRisk {
  /** the service whose terms apply ("Anthropic (Claude plans)") */
  provider: string;
  /** a link to those terms */
  terms: string;
  /** what the extension needs or does, one line each ("your local Claude Code login") */
  needs: string[];
  /** why it is at the user's risk, in a sentence */
  note: string;
}

function readRisk(r: unknown): ExtensionRisk | undefined | { error: string } {
  if (r === undefined) return undefined;
  const x = r as Partial<ExtensionRisk>;
  if (!x || typeof x.provider !== "string" || typeof x.terms !== "string" || typeof x.note !== "string" || !Array.isArray(x.needs))
    return { error: "risk needs provider, terms, note and needs" };
  return { provider: x.provider, terms: x.terms, note: x.note, needs: x.needs.filter((n): n is string => typeof n === "string") };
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
  const risk = readRisk(m.risk);
  if (risk && "error" in risk) return risk;
  return {
    id: m.id,
    title: m.title.trim(),
    description: m.description,
    api: m.api,
    optional: m.optional !== false,
    order: typeof m.order === "number" ? m.order : 100,
    server: m.server,
    web: m.web,
    risk,
  };
}
