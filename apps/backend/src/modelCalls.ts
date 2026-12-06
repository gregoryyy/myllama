// Every model call (ModelCalls in @myllama/extension-api/server): a chat's reply and its tool rounds
// (chat/roundLoop.ts), ⌘K rewrites, claim checks, compaction, MCP sampling and the extensions' calls
// (graph extraction, templates, memory, the research tree). One path for all of them, so each is masked
// like its chat or project, stops at a used-up budget (a chat's own reply only warns: budget: false) and
// has its usage recorded.
import type { BudgetStatus, ChatEvent, ChatRequest } from "@myllama/core";
import { BudgetBlocked, ModelFailed, type ModelCalls } from "@myllama/extension-api/server";
import type { HookBus } from "@myllama/kernel/hooks";
import { privacyChat, type NameMap } from "@myllama/privacy/pseudonyms";
import { usageEvent } from "@myllama/stats/usage";
import type { Store } from "@myllama/store/db";
import { resolveModel, type HostCallOptions, type HostModelCalls, type ResolvedModel } from "./chat/models.ts";
import type { Providers } from "./providers.ts";

export interface ModelCallDeps {
  providers: Providers;
  store: Pick<Store, "insertUsage">;
  hooks: Pick<HookBus, "first">;
  /** the budgets as they stand now */
  budgets: () => BudgetStatus[];
}

/** Why a used-up budget blocks a call to this provider in this project, or null. */
export function budgetBlock(budgets: BudgetStatus[], providerId: string, projectId: string | null): string | null {
  const hit = budgets.find(
    (b) => b.exceeded && (b.scope === "total" || (b.scope === "provider" && b.id === providerId) || (b.scope === "project" && b.id === projectId)),
  );
  if (!hit) return null;
  const which = hit.scope === "total" ? "" : `${hit.id} `;
  return `the ${hit.period === "day" ? "daily" : "monthly"} ${which}budget ($${hit.limitUsd}) is used up`;
}

/** The model's options from models.yaml, and the provider's output limit (Anthropic needs one). */
export function modelOptions(providers: Providers, ref: string): { keepAlive?: string; numCtx?: number; temperature?: number; maxOutputTokens?: number } {
  const o = providers.override(ref);
  const anthropic = providers.typeOf(ref.slice(0, ref.indexOf(":"))) === "anthropic";
  return {
    keepAlive: o?.keepAlive,
    numCtx: o?.numCtx,
    temperature: o?.temperature,
    maxOutputTokens: o?.maxOutputTokens ?? (anthropic ? providers.config.maxOutputTokens : undefined),
  };
}

export function modelCalls(d: ModelCallDeps): HostModelCalls {
  async function* stream(model: string | ResolvedModel, req: Omit<ChatRequest, "model">, opts: HostCallOptions): AsyncIterable<ChatEvent> {
    const rm = typeof model === "string" ? await resolveModel(d.providers, model) : model;
    const billing = d.providers.billingOf(rm.providerId);
    const projectId = opts.conversation ? (opts.conversation.projectId ?? null) : (opts.projectId ?? null);
    if (opts.budget !== false && billing === "api") {
      const blocked = budgetBlock(d.budgets(), rm.providerId, projectId);
      if (blocked) throw new BudgetBlocked(blocked);
    }
    let names: NameMap | null = null;
    if (billing !== "local") {
      names = opts.privacy !== undefined ? opts.privacy : d.hooks.first("privacy", { conv: opts.conversation ?? { projectId }, providerId: rm.providerId });
    }
    const o = modelOptions(d.providers, rm.ref);
    const full: ChatRequest = {
      ...req,
      model: rm.modelId,
      keepAlive: req.keepAlive ?? o.keepAlive,
      options: {
        numCtx: req.options?.numCtx ?? o.numCtx,
        temperature: req.options?.temperature ?? o.temperature,
        maxOutputTokens: req.options?.maxOutputTokens ?? o.maxOutputTokens,
      },
    };
    const chat = privacyChat(names, (r, s) => rm.provider.chat(r, s));
    for await (const ev of chat(full, opts.signal ?? new AbortController().signal)) {
      if (ev.type === "usage")
        d.store.insertUsage(
          usageEvent(
            {
              provider: rm.providerId,
              modelRef: rm.ref,
              kind: opts.kind,
              billing,
              contextWindow: rm.model.contextWindow,
              conversationId: opts.conversation?.id ?? null,
              nodeId: opts.nodeId ?? null,
              // a chat's usage goes with the chat (its project is looked up when counted, so it follows a move)
              projectId: opts.conversation?.id ? null : projectId,
              ...(opts.segments ? { segments: opts.segments } : {}),
            },
            ev.usage,
            { contextUsedAtSend: ev.usage.inputTokens },
          ),
        );
      yield ev;
    }
  }

  async function ask(ref: string, messages: Parameters<ModelCalls["ask"]>[1], opts: Parameters<ModelCalls["ask"]>[2]): Promise<string> {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 10 * 60_000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let text = "";
    let error: string | undefined;
    const req: Omit<ChatRequest, "model"> = {
      messages,
      effort: opts.effort,
      options: { temperature: opts.temperature, maxOutputTokens: opts.maxOutputTokens },
    };
    for await (const ev of stream(ref, req, { ...opts, signal })) {
      if (ev.type === "text_delta") text += ev.text;
      else if (ev.type === "done" && (ev.stopReason === "error" || ev.stopReason === "refusal"))
        error = ev.error ?? (ev.stopReason === "refusal" ? "the model declined" : "the model failed");
    }
    if (error && !text) throw new ModelFailed(`${ref}: ${error}`);
    return text;
  }

  return { ask, stream };
}
