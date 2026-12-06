// Apps allowed to use the OpenAI-compatible API (M26): each has a name, an optional project and a key.
// Only a hash of the key is kept; the key itself is shown once, when the app is added.
import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { migrate } from "@myllama/extension-api/migrate";

export interface ApiClient {
  id: string;
  name: string;
  /** the project its requests use unless the model names another (project/<id>/<model>) */
  projectId: string | null;
  /** the key's last four characters, to tell keys apart */
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export class Clients {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, "openai.clients", [
      `CREATE TABLE IF NOT EXISTS api_clients (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      key_hash TEXT NOT NULL UNIQUE,
      hint TEXT NOT NULL,
      project_id TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      requests INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0
    )`,
    ]);
  }

  private static row(r: Record<string, unknown>): ApiClient {
    return {
      id: r.id as string,
      name: r.name as string,
      projectId: (r.project_id as string | null) ?? null,
      hint: r.hint as string,
      createdAt: r.created_at as string,
      lastUsedAt: (r.last_used_at as string | null) ?? null,
      requests: Number(r.requests),
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
    };
  }

  list(): ApiClient[] {
    return (this.db.prepare("SELECT * FROM api_clients ORDER BY created_at").all() as Array<Record<string, unknown>>).map(Clients.row);
  }

  /** A new app and its key (the only time the key is returned). */
  add(name: string, projectId: string | null): { client: ApiClient; key: string } {
    const clean = name.trim().slice(0, 60);
    if (!clean) throw new Error("give the app a name");
    if (this.list().some((c) => c.name.toLowerCase() === clean.toLowerCase())) throw new Error(`there is already an app called ${clean}`);
    const key = `mlk-${randomBytes(24).toString("base64url")}`;
    const id = randomBytes(8).toString("hex");
    this.db
      .prepare("INSERT INTO api_clients (id, name, key_hash, hint, project_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, clean, hash(key), key.slice(-4), projectId, new Date().toISOString());
    return { client: this.get(id)!, key };
  }

  get(id: string): ApiClient | null {
    const r = this.db.prepare("SELECT * FROM api_clients WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? Clients.row(r) : null;
  }

  /** The app a key belongs to. */
  byKey(key: string | null | undefined): ApiClient | null {
    if (!key?.startsWith("mlk-")) return null;
    const r = this.db.prepare("SELECT * FROM api_clients WHERE key_hash = ?").get(hash(key)) as Record<string, unknown> | undefined;
    return r ? Clients.row(r) : null;
  }

  setProject(id: string, projectId: string | null): ApiClient | null {
    this.db.prepare("UPDATE api_clients SET project_id = ? WHERE id = ?").run(projectId, id);
    return this.get(id);
  }

  remove(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM api_clients WHERE id = ?").run(id).changes) > 0;
  }

  /** Count a request against the app. */
  used(id: string, inputTokens: number, outputTokens: number): void {
    this.db
      .prepare(
        "UPDATE api_clients SET requests = requests + 1, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, last_used_at = ? WHERE id = ?",
      )
      .run(inputTokens, outputTokens, new Date().toISOString(), id);
  }
}
