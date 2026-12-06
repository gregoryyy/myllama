// Obsidian vaults in the library (ROAD.md M16), under /api/ext/knowledge-graph:
//   POST /vault/read { root }  ·  POST /vault/propose { root, folder, entityIds?, limit? }  ·  POST /vault/write { root, folder, notes }
import { HttpError, parse } from "@myllama/extension-api/http";
import type { ExtensionContext } from "@myllama/extension-api/server";
import type { Hono } from "hono";
import { z } from "zod";
import { fileNamer } from "../fileNames.ts";
import { proposeNotes, readNotes, vaults, writeNotes } from "../vault.ts";
import { type RequestKit, route } from "./kit.ts";

const VaultRead = z.object({ root: z.string().min(1).max(1000) });
const VaultPropose = z.object({
  root: z.string().min(1).max(1000),
  folder: z.string().min(1).max(300),
  entityIds: z.array(z.string().max(40)).max(500).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
const VaultWrite = z.object({
  root: z.string().min(1).max(1000),
  folder: z.string().min(1).max(300),
  notes: z.array(z.object({ path: z.string().min(1).max(500), before: z.string().nullable(), after: z.string().max(200_000) })).max(500),
});

interface Deps {
  ctx: Pick<ExtensionContext, "library">;
  kit: RequestKit;
}

export function mountVaultRoutes(app: Hono, d: Deps): void {
  const { ctx } = d;
  const { pick, idle, changed } = d.kit;
  const name = () => fileNamer(ctx);
  const vaultOf = (root: string) => {
    const v = vaults(ctx.library).find((x) => x.root === root);
    if (!v) throw new HttpError(404, "not a vault in the library (a library folder with an .obsidian folder)");
    return v;
  };
  const notesOf = (root: string) =>
    ctx.library.files({ status: "indexed", limit: 20000 }).filter((f) => f.root === root && f.rel.toLowerCase().endsWith(".md"));
  app.post(
    "/vault/read",
    route(async (c) => {
      const { id, store } = pick(c, true);
      idle(id);
      const { root } = await parse(c, VaultRead);
      vaultOf(root);
      const r = readNotes(store, notesOf(root), (f) => ctx.library.fileText(f));
      store.suggestMerges();
      changed();
      return r;
    }),
  );
  app.post(
    "/vault/propose",
    route(async (c) => {
      const { store } = pick(c);
      const b = await parse(c, VaultPropose);
      vaultOf(b.root);
      const inVault = new Map(notesOf(b.root).map((f) => [f.id, f.rel.split("/").pop()!.replace(/\.md$/i, "")]));
      const noteNames = new Set([...inVault.values()].map((n) => n.toLowerCase()));
      const pickEntities = b.entityIds?.length
        ? b.entityIds.map((e) => store.entity(e)).filter((e): e is NonNullable<typeof e> => !!e)
        : store
            .entities({ limit: 5000 })
            .filter((e) => e.type !== "tag" && !noteNames.has(e.label.toLowerCase()))
            .slice(0, b.limit ?? 20);
      try {
        return { proposals: proposeNotes(store, b.root, b.folder, pickEntities, name(), inVault) };
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }),
  );
  app.post(
    "/vault/write",
    route(async (c) => {
      const b = await parse(c, VaultWrite);
      vaultOf(b.root);
      try {
        return writeNotes(b.root, b.folder, b.notes);
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }),
  );
}
