// Deep research jobs API, under /api/ext/research: stop, resume (with an edited plan, or answers to the clarifying questions) (optionally with an edited plan) and watch a running job.
// Resume and watch stream the job's progress like a chat answer.
import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { ServerChatEvent } from "@myllama/core";
import type { ChatStore } from "@myllama/extension-api/server";
import type { ResearchJobs } from "./researchJobs.ts";

export function mountResearchRoutes(app: Hono, deps: { jobs: ResearchJobs; store: ChatStore }) {
  const { jobs, store } = deps;

  /** Stream a running job's events until it finishes or the client goes away (the job keeps going). */
  const follow = (c: Context, nodeId: string) =>
    streamSSE(c, async (stream) => {
      const send = async (e: ServerChatEvent) => {
        if (!stream.aborted) await stream.writeSSE({ data: JSON.stringify(e) }).catch(() => undefined);
      };
      const node = store.getNode(nodeId)!;
      const conversation = store.getConversation(node.conversationId)!;
      await send({ type: "conversation", conversation });
      await send({ type: "assistant_node", node });
      const sub = jobs.subscribe(nodeId, (e) => void send(e));
      if (!sub) {
        await send({ type: "final", node: store.getNode(nodeId)!, conversation: store.getConversation(conversation.id) ?? conversation });
        return;
      }
      await Promise.race([sub.done, new Promise<void>((r) => stream.onAbort(() => r()))]);
      sub.unsubscribe();
    });

  app.post("/:nodeId/stop", (c) => c.json({ stopped: jobs.stop(c.req.param("nodeId")) }));

  app.post("/:nodeId/resume", async (c) => {
    const nodeId = c.req.param("nodeId");
    if (!store.getNode(nodeId)) return c.json({ error: "answer not found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as {
      plan?: Array<{ question?: unknown; query?: unknown }>;
      answers?: Array<{ question?: unknown; answer?: unknown }>;
      skip?: unknown;
    };
    const plan = Array.isArray(body.plan)
      ? body.plan
          .flatMap((p) =>
            typeof p?.question === "string" && p.question.trim()
              ? [{ question: p.question.slice(0, 500), query: typeof p.query === "string" ? p.query.slice(0, 200) : undefined }]
              : [],
          )
          .slice(0, 8)
      : undefined;
    // answers to the clarifying questions (M14); `skip` goes on without them
    const answers =
      body.skip === true
        ? []
        : Array.isArray(body.answers)
          ? body.answers
              .flatMap((a) =>
                typeof a?.question === "string" && typeof a.answer === "string"
                  ? [{ question: a.question.slice(0, 300), answer: a.answer.slice(0, 1000) }]
                  : [],
              )
              .slice(0, 4)
          : undefined;
    try {
      await jobs.resume(nodeId, plan, answers);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    return follow(c, nodeId);
  });

  app.post("/:nodeId/watch", (c) => {
    const nodeId = c.req.param("nodeId");
    if (!store.getNode(nodeId)) return c.json({ error: "answer not found" }, 404);
    return follow(c, nodeId);
  });

  app.get("/:nodeId", (c) => c.json({ running: jobs.isRunning(c.req.param("nodeId")) }));
}
