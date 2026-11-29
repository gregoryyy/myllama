// Deep research (DESIGN.md §5.3): background jobs that plan, search, read and write a cited report.
import { webSearch } from "@myllama/search";
import { resolveModel } from "../chat/index.ts";
import { DATA_DIR } from "../config.ts";
import { documentChanged } from "../routes/documentRoutes.ts";
import type { Feature } from "../kernel/feature.ts";
import { fetchPageText } from "@myllama/research/pages";
import { ResearchJobs } from "../researchJobs.ts";
import { mountResearchRoutes } from "../routes/researchRoutes.ts";
import { searchSettings } from "../search.ts";

export const researchFeature: Feature = {
  id: "research",
  title: "Deep research",
  init(k) {
    const { providers, settings, secrets, stats, documents, projectDocs } = k;
    k.research = new ResearchJobs({
      store: k.store,
      documents,
      dataDir: DATA_DIR,
      resolve: (ref) => resolveModel(providers, ref),
      billing: (id) => providers.billingOf(id),
      options: (ref) => {
        const o = providers.override(ref);
        const anthropic = providers.typeOf(ref.slice(0, ref.indexOf(":"))) === "anthropic";
        return {
          keepAlive: o?.keepAlive,
          numCtx: o?.numCtx,
          temperature: o?.temperature,
          maxOutputTokens: o?.maxOutputTokens ?? (anthropic ? providers.config.maxOutputTokens : undefined),
        };
      },
      search: async (q, signal) => {
        const r = await webSearch(q, searchSettings(settings, secrets), { limit: 8, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
        return { provider: r.provider, results: r.results };
      },
      fetchPage: (url, signal) => fetchPageText(url, { signal }),
      budgetBlock: (providerId, projectId) => {
        const hit = stats
          .budgets(settings.config.budgets)
          .find((b) => b.exceeded && (b.scope === "total" || (b.scope === "provider" && b.id === providerId) || (b.scope === "project" && b.id === projectId)));
        if (!hit) return null;
        const which = hit.scope === "total" ? "" : `${hit.id} `;
        return `the ${hit.period === "day" ? "daily" : "monthly"} ${which}budget ($${hit.limitUsd}) is used up`;
      },
      documentChanged: (id, versionId, content) => documentChanged({ documents, projectDocs }, id, versionId, content),
      // masking for a job comes from the privacy feature (the parts the job stored)
      names: (parts, conversationId) => k.hooks.first("privacy_parts", { parts, conversationId: conversationId ?? null }),
    });
    void k.research.resumeInterrupted();
  },
  routes: (app, k) => mountResearchRoutes(app, { jobs: k.research, store: k.store }),
};
