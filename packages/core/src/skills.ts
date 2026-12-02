// Skills, and the later features' shared types (DESIGN.md §3.4 and after).
import type { ToolPolicy } from "./tools.ts";

// ---------- skills (DESIGN.md §3.4) ----------

/** Pseudonymization (privacy): a name replaced by a placeholder before text leaves the machine. */
export type PseudonymKind = "person" | "org" | "place" | "other";

export interface PseudonymEntry {
  name: string;
  aliases?: string[];
  kind: PseudonymKind;
  /** e.g. PERSON_1 (sent as [PERSON_1]) */
  placeholder?: string;
}

/** Identifiers masked by pattern (pseudonyms.yaml `patterns:`). */
export interface MaskPatterns {
  email: boolean;
  phone: boolean;
  iban: boolean;
  card: boolean;
  ip: boolean;
  /** street addresses (German, English and French forms), with postcode and town when they follow (M30) */
  address: boolean;
  /** dates next to "born", "geb.", "né le"…: other dates stay (M30) */
  birthdate: boolean;
  /** your own: a label (gives the placeholder, e.g. CUSTOMER_NUMBER_1) and a regular expression */
  custom: Array<{ label: string; regex: string }>;
}

/** A name found in a chat by detection (not on the list), masked like a listed one unless you say not to. */
export interface FoundName {
  name: string;
  kind: PseudonymKind;
  /** e.g. PERSON_7: kept, so the name reads the same in every chat */
  placeholder: string;
  /** auto: masked; ignored: never masked (and not found again) */
  status: "auto" | "ignored";
  /** the chat it was first found in */
  conversationId: string | null;
  foundAt: string;
  /** you've seen it (the chat's notice is dismissed) */
  reviewed: boolean;
  /** what found it: worker (GLiNER) or model (a local model) */
  engine: string;
}

/** How names are found in chats that mask names (GET /api/pseudonyms/detection). */
export interface NameDetectionStatus {
  /** what's in use: worker (GLiNER in the Python worker), model (a local model), off */
  engine: "worker" | "model" | "off";
  /** the setting: auto picks worker, then model */
  setting: "auto" | "worker" | "model" | "off";
  /** the local model used when engine is model */
  model: string | null;
  detail: string;
  /** the last failure, if the last scan failed */
  error: string | null;
}

/** A name a local model found, for you to confirm. */
export interface PseudonymSuggestion {
  name: string;
  aliases: string[];
  kind: PseudonymKind;
  /** already in the names file */
  known: boolean;
}

/** One MCP server from ~/.myllama/mcp.yaml (DESIGN.md §10). */
export interface McpServerInfo {
  name: string;
  transport: "stdio" | "http";
  /** the command line or URL */
  target: string;
  enabled: boolean;
  status: "off" | "starting" | "ready" | "error";
  error?: string;
  version?: string;
  /** default approval for its tools */
  policy: ToolPolicy;
  tools: Array<{ name: string; fullName: string; description: string; policy: ToolPolicy }>;
  /** the last lines the server wrote to stderr */
  stderr: string[];
}

export interface McpStatus {
  file: string;
  exists: boolean;
  /** mcp.yaml couldn't be read */
  error: string | null;
  servers: McpServerInfo[];
}

/** GET /api/skills/:name */
export interface SkillDetail extends SkillInfo {
  body: string;
  /** path under ~/.myllama for the file editor (editable skills only) */
  file: string | null;
}

export interface SkillInfo {
  /** GET /api/skills/claude: a copy is already in ~/.myllama/skills */
  imported?: boolean;
  name: string;
  description: string;
  /** myllama: ~/.myllama/skills · project: <project>/skills · claude: ~/.claude/skills · claude-synced: Claude's synced copies */
  source: "myllama" | "project" | "claude" | "claude-synced";
  /** the skill's folder */
  path: string;
  enabled: boolean;
  /** tokens of the instructions (SKILL.md body) */
  tokens: number;
  /** other files in the folder, relative paths */
  resources: string[];
  /** SKILL.md can be edited in myllama (Claude's skills are shown read-only) */
  editable: boolean;
  lastUsed?: string | null;
  uses?: number;
}
