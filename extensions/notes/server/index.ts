// Annotations (ROAD.md §3 M23): highlights in messages with a note, colour and tags; the Notes page;
// a chat exported as Markdown with its highlights. Tags and colours on chats are kept with the chat.
// The highlights are in the extension's own tables (annotations.ts); chat search finds them through
// the chat_search hook.
import type { DatabaseSync } from "node:sqlite";
import { defineExtension } from "@myllama/extension-api/server";
import { Annotations } from "./annotations.ts";
import { mountNotesRoutes } from "./notes.ts";

const stores = new WeakMap<DatabaseSync, Annotations>();
const notesOf = (db: DatabaseSync): Annotations => {
  let n = stores.get(db);
  if (!n) stores.set(db, (n = new Annotations(db)));
  return n;
};

export default defineExtension({
  init: (ctx) => void notesOf(ctx.db),
  hooks: (ctx) => ({ chat_search: ({ match }) => notesOf(ctx.db).searchHits(match) }),
  routes: (app, ctx) => mountNotesRoutes(app, { store: ctx.chats, notes: notesOf(ctx.db), broadcast: ctx.broadcast }),
});
