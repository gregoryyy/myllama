// Settings (ARCH.md §3).
import type { ProviderStatus } from "./chat.ts";

// ---------- settings (ARCH.md §3) ----------

export type ConfigFileName = "config" | "providers" | "models";

export type SecretSource = "keychain" | "file" | "env" | "literal";

export interface SecretStatus {
  name: string;
  set: boolean;
  source: SecretSource | null;
}

export interface ProviderSettingsView {
  id: string;
  type: "ollama" | "anthropic" | "openai" | "mistral" | "claude-code" | "codex" | "vibe";
  enabled: boolean;
  baseUrl?: string;
  /** "responses" | "chat" for openai-type providers */
  api?: string;
  /** reference as written in providers.yaml, e.g. "${keychain:anthropic}"; literal keys are never returned */
  apiKeyRef?: string;
  /** secret name this provider's key is stored under */
  secretName?: string;
  key: SecretStatus | null;
  status: ProviderStatus;
  builtIn: boolean;
  options: Record<string, unknown>;
  /**
   * For Claude Code, Codex and Vibe (M35): whether their extension is added, and the terms the user
   * accepts to use it at their own risk.
   */
  extension?: {
    added: boolean;
    id: string;
    risk?: { provider: string; terms: string; needs: string[]; note: string };
    /** when the user accepted the terms (ISO date), or null */
    accepted: string | null;
  };
}

export interface SettingsFileView {
  name: ConfigFileName;
  path: string;
  exists: boolean;
  /** validation or parse error; the last good config stays in use */
  error: string | null;
}

export interface SettingsView {
  home: string;
  files: SettingsFileView[];
  /** parsed config.yaml values (after defaults) */
  config: Record<string, unknown>;
  /** JSON Schema of config.yaml, used to render the General form */
  configSchema: unknown;
  providers: ProviderSettingsView[];
  modelOverrides: Record<string, Record<string, unknown>>;
  secretsBackend: "keychain" | "file";
  search: SearchSettingsView;
}

export interface SearchSettingsView {
  /** configured choice: "auto" or a provider id */
  provider: string;
  /** provider auto mode (or the explicit choice) would use now */
  active: string | null;
  searxngUrl: string | null;
  providers: Array<{ id: string; name: string; cost: string; needsKey: boolean; needsUrl: boolean; description: string; available: boolean; reason?: string }>;
  keys: { brave: SecretStatus; tavily: SecretStatus };
}

/** A change to one YAML file: set or delete the value at a key path. */
export type SettingsOp = { path: (string | number)[]; value: unknown } | { path: (string | number)[]; delete: true };
