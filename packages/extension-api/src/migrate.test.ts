import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { addColumn, hasColumn, migrate } from "./migrate.ts";

const version = (db: DatabaseSync, name: string) =>
  (db.prepare("SELECT version FROM ext_schema WHERE name = ?").get(name) as { version: number } | undefined)?.version;

describe("extension migrations", () => {
  it("run each step once, in order, and keep a version per name", () => {
    const db = new DatabaseSync(":memory:");
    const steps = ["CREATE TABLE IF NOT EXISTS t (a TEXT)", (d: DatabaseSync) => addColumn(d, "t", "b", "INTEGER NOT NULL DEFAULT 0")];
    migrate(db, "x.part", steps);
    migrate(db, "x.part", steps);
    expect(version(db, "x.part")).toBe(2);
    expect(hasColumn(db, "t", "b")).toBe(true);
    migrate(db, "y.part", ["CREATE TABLE u (a TEXT)"]);
    expect(version(db, "y.part")).toBe(1);
    // a later step runs on the next start
    migrate(db, "x.part", [...steps, "CREATE INDEX t_a ON t (a)"]);
    expect(version(db, "x.part")).toBe(3);
  });

  it("accept tables made before the extension used migrations", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t (a TEXT, b INTEGER)");
    migrate(db, "x.part", ["CREATE TABLE IF NOT EXISTS t (a TEXT)", (d) => addColumn(d, "t", "b", "INTEGER")]);
    expect(version(db, "x.part")).toBe(2);
  });

  it("roll a failed step back and refuse a database from a newer version", () => {
    const db = new DatabaseSync(":memory:");
    expect(() => migrate(db, "x.part", ["CREATE TABLE t (a TEXT)", "CREATE TABLE v (a TEXT); INSERT INTO nowhere VALUES (1)"])).toThrow(
      /x\.part: migration 2 failed/,
    );
    expect(version(db, "x.part")).toBe(1);
    expect(hasColumn(db, "v", "a")).toBe(false);
    migrate(db, "z.part", ["CREATE TABLE z (a TEXT)", "CREATE TABLE z2 (a TEXT)"]);
    expect(() => migrate(db, "z.part", ["CREATE TABLE z (a TEXT)"])).toThrow(/version 2.*knows 1/);
  });
});
