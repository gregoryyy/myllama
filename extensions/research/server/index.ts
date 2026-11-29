// Deep research (DESIGN.md §5.3): background jobs that plan, search, read and write a cited report.
// The chat starts a job through the `research` contract; the routes stop, resume and watch one.
import { defineExtension } from "@myllama/extension-api/server";
import { fetchPageText } from "@myllama/research/pages";
import { ResearchJobs } from "./researchJobs.ts";
import { mountResearchRoutes } from "./researchRoutes.ts";

let jobs: ResearchJobs;

export default defineExtension({
  init(ctx) {
    jobs = new ResearchJobs({
      store: ctx.chats,
      db: ctx.db,
      broadcast: ctx.broadcast,
      documents: ctx.documents,
      dataDir: ctx.dataDir,
      resolve: (ref) => ctx.models.resolve(ref),
      billing: (id) => ctx.models.billing(id),
      options: (ref) => ctx.models.options(ref),
      search: (q, signal) => ctx.search.web(q, signal),
      fetchPage: (url, signal) => fetchPageText(url, { signal }),
      budgetBlock: (providerId, projectId) => ctx.budgets.blocked(providerId, projectId),
      documentChanged: (id, versionId, content) => ctx.documentChanged(id, versionId, content),
      // masking for a job comes from the privacy feature (the parts the job stored)
      names: (parts, conversationId) => ctx.privacy.namesFor(parts, conversationId ?? null),
    });
    ctx.provide("research", jobs);
    void jobs.resumeInterrupted();
  },
  routes: (app, ctx) => mountResearchRoutes(app, { jobs, store: ctx.chats }),
});
