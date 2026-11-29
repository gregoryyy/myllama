// Starred answers: a bookmark on an answer, listed on the Starred page.
import { defineExtension } from "@myllama/extension-api/server";
import { mountStarRoutes } from "./stars.ts";

export default defineExtension({
  routes: (app, ctx) => mountStarRoutes(app, { store: ctx.chats }),
});
