// Ollama model management (DESIGN.md §3.2, M7).

// ---------- Ollama model management (DESIGN.md §3.2, M7) ----------

export interface OllamaInstalled {
  name: string;
  size: number;
  digest: string;
  modifiedAt: string;
  capabilities: string[];
  family?: string;
  parameterSize?: string;
  quantization?: string;
  format?: string;
  parent?: string;
}

export interface OllamaRunning {
  name: string;
  /** bytes in memory */
  size: number;
  sizeVram: number;
  expiresAt?: string;
  /** context length it was loaded with */
  contextLength?: number;
}

export interface OllamaModelDetail {
  name: string;
  suggestedName: string;
  /** trained context length */
  contextLength?: number;
  parameters: string[];
  system: string | null;
  template: string | null;
  license: string | null;
  capabilities: string[];
  details: Record<string, unknown>;
  /** starting point for "Create variant" */
  modelfile: string;
}

export interface OllamaPullJob {
  id: string;
  name: string;
  status: "running" | "done" | "error" | "cancelled";
  /** Ollama's status text, e.g. "pulling manifest", "verifying sha256 digest" */
  phase: string;
  completed: number;
  total: number;
  startedAt: string;
  finishedAt?: string;
  error?: string;
}
