// Annotations (ROAD.md §3 M23): highlights in messages with a note, colour and tags; the Notes page;
// a chat exported as Markdown with its highlights. Tags and colours on chats are kept with the chat.
import { defineExtension } from "@myllama/extension-api/server";
import { mountNotesRoutes } from "./notes.ts";

export default defineExtension({
  routes: (app, ctx) => mountNotesRoutes(app, { store: ctx.chats, broadcast: ctx.broadcast }),
});
