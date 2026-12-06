// Numbered schema changes for an extension's own tables (docs/extensions.md, "Tables"). The core
// database has its own list (store/src/migrations.ts, PRAGMA user_version); each extension part keeps
// its version in ext_schema under a name of its own, so parts change their tables independently.
import type { DatabaseSync } from "node:sqlite";

/** One step: SQL, or a function for what SQL alone can't say (a column that may exist already). */
export type Migration = string | ((db: DatabaseSync) => void);

/**
 * Bring `name`'s tables up to date: run the steps after the version stored for it, each in a
 * transaction, and store the new version. Tables made before an extension used migrations have no
 * version yet, so its first steps must accept what is already there (CREATE TABLE IF NOT EXISTS,
 * addColumn). Throws when the database was written by a newer myllama.
 */
export function migrate(db: DatabaseSync, name: string, steps: Migration[]): void {
  db.exec("CREATE TABLE IF NOT EXISTS ext_schema (name TEXT PRIMARY KEY, version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM ext_schema WHERE name = ?").get(name) as { version: number } | undefined;
  const from = row?.version ?? 0;
  if (from > steps.length) throw new Error(`${name}: the database is at version ${from}, this myllama knows ${steps.length}; update myllama`);
  for (let v = from; v < steps.length; v++) {
    const step = steps[v]!;
    db.exec("BEGIN");
    try {
      if (typeof step === "string") db.exec(step);
      else step(db);
      db.prepare("INSERT INTO ext_schema (name, version) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET version = excluded.version").run(name, v + 1);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new Error(`${name}: migration ${v + 1} failed: ${(err as Error).message}`);
    }
  }
}

/** Whether a table has a column. */
export function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
}

/** Add a column unless it is there already (for steps that tables made before migrations may have). */
export function addColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
