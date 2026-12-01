// The research workspace for other extensions (M27): seed a project's question tree, research a
// question on the server in its own project chat (as the Research tab would, without clarifying
// questions), and read a run's result.
import type { ContentPart } from "@myllama/core";
import type { ExtensionContext, ResearchWorkspace, SeedQuestion } from "@myllama/extension-api/server";
import { DEFAULT_BUDGET } from "@myllama/research/research";
import type { ResearchJobs } from "./researchJobs.ts";
import type { QuestionTree } from "./tree.ts";
import { reportOf } from "./treeRoutes.ts";

export function researchWorkspace(ctx: ExtensionContext, jobs: ResearchJobs, tree: QuestionTree): ResearchWorkspace {
  const changed = (projectId: string) => ctx.broadcast({ type: "research_tree_changed", projectId });
  const key = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

  return {
    seed(projectId, questions) {
      let added = 0;
      const add = (list: SeedQuestion[], parentId: string | null) => {
        const here = tree.children(projectId, parentId);
        for (const q of list) {
          const found = here.find((x) => key(x.question) === key(q.question));
          const node = found ?? tree.add(projectId, { question: q.question, parentId, notes: q.notes ?? null });
          if (!found) added++;
          if (q.children?.length) add(q.children, node.id);
        }
      };
      add(questions, null);
      if (added) changed(projectId);
      return added;
    },

    async ask(o) {
      const m = await ctx.models.resolve(o.modelRef);
      const text = o.question.trim();
      const conversation = ctx.chats.createConversation(text.slice(0, 120), { projectId: o.projectId, library: true });
      const user = ctx.chats.insertNode({ conversationId: conversation.id, parentId: null, role: "user", content: [{ type: "text", text }] });
      const node = ctx.chats.insertNode({ conversationId: conversation.id, parentId: user.id, role: "assistant", content: [], modelRef: m.ref });
      const conv = ctx.chats.updateConversation(conversation.id, { rootId: user.id, activeLeafId: node.id }) ?? conversation;
      const search = o.web === false ? null : ctx.search.provider();
      const native = o.web !== false && !!m.model.capabilities.nativeWebSearch;
      const mode = search ? "myllama" : native ? "native" : "myllama";
      const online = ctx.models.billing(m.providerId) !== "local";
      jobs.start({
        conversation: conv,
        nodeId: node.id,
        model: m,
        input: {
          question: text,
          context: [],
          system: ctx.prompts.system(o.projectId, m.ref),
          mode,
          budget: { ...DEFAULT_BUDGET, ...o.limits },
          reviewPlan: false,
          clarify: false,
          sourcesLabel: ["Library", search ? `research via ${search}` : native ? "the model's web search" : null].filter(Boolean).join(" + "),
          library: true,
          web: !!search || native,
          // an online model gets names and identifiers masked, whatever the project says
          ...(online ? { privacy: { names: true, mask: true } } : {}),
        },
      });
      const q = tree.add(o.projectId, { question: text });
      tree.setRun(q.id, conv.id, node.id);
      changed(o.projectId);
      return { questionId: q.id, nodeId: node.id };
    },

    result(nodeId) {
      const node = ctx.chats.getNode(nodeId);
      if (!node) return null;
      const state = node.content.find((p): p is Extract<ContentPart, { type: "research" }> => p.type === "research")?.state;
      const text = node.content.find((p): p is Extract<ContentPart, { type: "text" }> => p.type === "text")?.text ?? "";
      const r = state?.documentId ? reportOf(ctx, state.documentId) : null;
      return {
        status: state?.status ?? "planning",
        answer: text.split(/\n\s*\n/)[0]?.trim() || null,
        documentId: state?.documentId ?? null,
        report: r?.text ?? null,
        sources: r?.sources ?? [],
      };
    },
  };
}
