// Deep research (DESIGN.md §8): background jobs that plan, search, read and write a cited report.
// The chat starts a job through the `research` contract; the routes stop, resume and watch one.
import { hitSource } from "@myllama/core";
import { defineExtension } from "@myllama/extension-api/server";
import { fetchPageText } from "@myllama/research/pages";
import { ResearchJobs } from "./researchJobs.ts";
import { mountResearchRoutes } from "./researchRoutes.ts";
import { QuestionTree } from "./tree.ts";
import { mountTreeRoutes } from "./treeRoutes.ts";
import { researchWorkspace } from "./workspaceApi.ts";

let jobs: ResearchJobs;
let tree: QuestionTree;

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
      library: async (q, signal) =>
        (await ctx.library.search(q, { k: 4, signal })).map((h) => ({ source: hitSource(h), text: `${h.heading ? `${h.heading}\n` : ""}${h.text}` })),
      fetchPage: (url, signal) => fetchPageText(url, { signal }),
      // the knowledge graph, when its extension is on (M17)
      graphBasis: (question, projectId, choice) => ctx.provided("knowledgeGraph")?.basis(question, { projectId, choice }) ?? null,
      budgetBlock: (providerId, projectId) => ctx.budgets.blocked(providerId, projectId),
      documentChanged: (id, versionId, content) => ctx.documentChanged(id, versionId, content),
      // masking for a job comes from the privacy feature (the parts the job stored)
      names: (parts, conversationId) => ctx.privacy.namesFor(parts, conversationId ?? null),
    });
    ctx.provide("research", jobs);
    // the question tree (M17), and for other extensions (M27)
    tree = new QuestionTree(ctx.db);
    ctx.provide("researchWorkspace", researchWorkspace(ctx, jobs, tree));
    void jobs.resumeInterrupted();
  },
  routes: (app, ctx) => {
    // the research workspace's question tree (M17) first: its paths would otherwise match /:nodeId/…
    mountTreeRoutes(app, ctx, tree);
    mountResearchRoutes(app, { jobs, store: ctx.chats });
  },
});
