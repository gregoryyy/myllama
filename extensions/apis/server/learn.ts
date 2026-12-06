// API integrations learned once (ROAD.md M46). With web search on, the model can integrate a service
// it has no tools for: it reads the service's documentation (web_search, web_fetch), drafts the calls
// the task needs (define_api), tries them (api_call: calls that only read run on their own, the rest
// ask you first), and keeps what worked (save_api). The draft becomes a small OpenAPI spec that the API
// tools run; a key goes to the Keychain through a field in the chat, never through the model. The
// profile then waits in the memory inbox; once you accept it, a chat whose message names the service
// gets its operations as tools, without reading the docs again.
import { hostKind } from "@myllama/common/net";
import type { Apis } from "@myllama/agents/apis";
import { readDraft } from "@myllama/agents/learnApi";
import type { BuiltIn, ExtensionContext, ToolVerdict } from "@myllama/extension-api/server";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const reads = (method: string) => method === "get" || method === "head";
const fail = (content: string, summary: string) => ({ content, summary, isError: true });

/** The tool names learning needs (offered with web search on). */
export const LEARN_TOOLS = ["define_api", "api_call", "save_api"];

const DRAFT_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", description: "short, lower-case: letters, digits, - and _ (open-meteo)" },
    title: { type: "string", description: "the service's name (Open-Meteo)" },
    baseUrl: { type: "string", description: "the URL the paths are relative to (https://api.open-meteo.com)" },
    docs: { type: "array", items: { type: "string" }, description: "the documentation pages you read" },
    auth: {
      type: "object",
      description: "how a key is sent; type none when the API needs no key",
      properties: {
        type: { type: "string", enum: ["none", "bearer", "header", "query"] },
        name: { type: "string", description: "the header (header) or query parameter (query) that carries the key" },
        keyUrl: { type: "string", description: "the page where the user makes a key" },
      },
    },
    operations: {
      type: "array",
      description: "only the calls the task needs",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "a word: getForecast" },
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
          path: { type: "string", description: "relative to baseUrl, with {name} for path parameters: /v1/forecast" },
          summary: { type: "string", description: "what it does, in a line" },
          params: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                in: { type: "string", enum: ["query", "path", "header"] },
                required: { type: "boolean" },
                type: { type: "string", enum: ["string", "number", "integer", "boolean", "array"] },
                description: { type: "string" },
              },
              required: ["name"],
            },
          },
          body: {
            type: "object",
            description: "for a JSON body: description and an example",
            properties: { description: { type: "string" }, example: { type: "object" } },
          },
        },
        required: ["id", "method", "path"],
      },
    },
  },
  required: ["name", "title", "baseUrl", "operations"],
};

/** The three tools, over the API tools runtime. */
export function learnTools(apis: () => Apis, ctx: ExtensionContext): BuiltIn[] {
  const op = (name: string, id: string) =>
    apis()
      .learnedApi(name)
      ?.ops.find((o) => o.id === id);
  return [
    {
      info: {
        name: "define_api",
        title: "Learn an API",
        description: "The model writes down the calls a task needs from a service's documentation; myllama runs them as API tools.",
      },
      defaultPolicy: "auto",
      def: {
        name: "define_api",
        description:
          "Integrate a web service you have no tool for. First read its API documentation (web_search, web_fetch). Then describe only the calls the task needs: " +
          "base URL, how a key is sent, and each operation with its parameters. myllama turns this into tools; if the service needs a key the user is asked for it " +
          "(you never see it). Next, try each operation with api_call, then keep what worked with save_api. Calling it again with the same name replaces the draft.",
        parameters: DRAFT_SCHEMA,
      },
      run: async (args, t) => {
        const r = readDraft(args);
        if ("problems" in r)
          return fail(`The draft has problems; fix them and call define_api again: ${r.problems}`, `Learning an API: ${r.problems.slice(0, 120)}`);
        const d = r.draft;
        let version: number;
        try {
          ({ version } = await apis().learn(d, { conversationId: t.conversationId ?? null }));
        } catch (e) {
          return fail(`Error: ${(e as Error).message}`, `Learning ${d.title}: ${(e as Error).message}`);
        }
        const api = apis().learnedApi(d.name);
        if (api?.status !== "ready")
          return fail(`The API couldn't be loaded: ${api?.error ?? "unknown error"}`, `Learning ${d.title}: ${api?.error ?? "failed"}`);
        let keyNote = "";
        if (apis().keyMissing(d.name)) {
          const where =
            d.auth.type === "bearer"
              ? "sent as a bearer token"
              : `sent as the ${d.auth.type} ${d.auth.name ?? (d.auth.type === "query" ? "api_key" : "X-Api-Key")}`;
          const given = t.askSecret
            ? await t.askSecret({
                title: d.title,
                label: `the API key (${where})`,
                url: d.auth.keyUrl ?? null,
                store: (v) => ctx.secrets.set(`api-${d.name}`, v),
                signal: t.signal,
              })
            : false;
          keyNote = given
            ? "\nThe user saved the key; calls send it (you don't see it)."
            : "\nThe user gave no key, so calls that need one will fail; say so, or ask them to add it in Settings → APIs.";
        }
        const lines = api.ops.map((o) => `- ${o.id}: ${o.method.toUpperCase()} ${o.path}${reads(o.method) ? "" : " (asks the user first)"}`);
        return {
          content:
            `${d.title} is defined (version ${version}) with ${lines.length} operation(s):\n${lines.join("\n")}${keyNote}\n\n` +
            `Now try the ones the task needs: api_call with api "${d.name}", the operation's id and its arguments. Fix the draft with define_api if a call fails because of it. ` +
            `When they work, call save_api so later chats can use them.`,
          summary: `Learned ${d.title}: ${lines.length} operation(s)${version > 1 ? `, version ${version}` : ""}`,
        };
      },
    },
    {
      info: {
        name: "api_call",
        title: "Try a learned API",
        description: "The model calls an operation of an API it learned; calls that change things ask first.",
      },
      defaultPolicy: "auto",
      def: {
        name: "api_call",
        description:
          "Call an operation of an API you defined with define_api (or learned before). Calls that only read run at once; others ask the user first.",
        parameters: {
          type: "object",
          properties: {
            api: { type: "string", description: "the API's name" },
            operation: { type: "string", description: "the operation's id" },
            arguments: { type: "object", description: "its parameters by name; a JSON body as body" },
          },
          required: ["api", "operation"],
        },
      },
      run: async (args, t) => {
        const name = str(args.api);
        const api = apis().learnedApi(name);
        if (!api) return fail(`There is no learned API ${name || "(no name)"}; define it first with define_api.`, `No learned API ${name}`);
        if (api.learned.status === "rejected") return fail(`The user turned the API ${name} down; don't use it.`, `${api.title}: turned down`);
        const o = op(name, str(args.operation));
        if (!o)
          return fail(
            `${api.title} has no operation ${str(args.operation)}; it has ${api.ops.map((x) => x.id).join(", ")}.`,
            `${api.title}: no operation ${str(args.operation)}`,
          );
        const tool = apis().tool(o.tool);
        if (!tool) return fail(`${api.title} isn't ready: ${api.error ?? api.status}`, `${api.title}: not ready`);
        const callArgs = args.arguments && typeof args.arguments === "object" ? (args.arguments as Record<string, unknown>) : {};
        return tool.run(callArgs, t);
      },
    },
    {
      info: {
        name: "save_api",
        title: "Keep a learned API",
        description: "The model keeps the operations that worked as a profile, which waits in the memory inbox.",
      },
      defaultPolicy: "auto",
      def: {
        name: "save_api",
        description:
          "Keep an API you defined and tested: the operations that worked become a profile in memory (the user confirms it), and later chats that name the service get them as tools without reading the docs again.",
        parameters: {
          type: "object",
          properties: {
            api: { type: "string", description: "the API's name" },
            summary: { type: "string", description: "what it is for, in a line (weather forecasts by place)" },
            operations: { type: "array", items: { type: "string" }, description: "the ids to keep (default: every one that worked)" },
          },
          required: ["api", "summary"],
        },
      },
      run: async (args, t) => saveApi(apis(), ctx, args, { projectId: t.projectId ?? null, conversationId: t.conversationId ?? null }),
    },
  ];
}

/** save_api: the operations that worked, a summary, and the profile to the memory inbox. */
async function saveApi(apis: Apis, ctx: ExtensionContext, args: Record<string, unknown>, w: { projectId: string | null; conversationId: string | null }) {
  const name = str(args.api);
  const api = apis.learnedApi(name);
  if (!api) return fail(`There is no learned API ${name || "(no name)"}.`, `No learned API ${name}`);
  const worked = (id: string) => {
    const s = api.learned.tested[id]?.status;
    return s !== undefined && s >= 200 && s < 300;
  };
  const asked = Array.isArray(args.operations) ? (args.operations as unknown[]).map(str).filter(Boolean) : null;
  const keep = api.ops.filter((o) => (asked ? asked.includes(o.id) : true) && worked(o.id));
  if (!keep.length)
    return fail(
      `None of ${asked ? "those operations" : `${api.title}'s operations`} has worked yet: try them with api_call first.`,
      `${api.title}: nothing tested`,
    );
  const summary = str(args.summary).slice(0, 300) || api.title;
  apis.choose(
    name,
    keep.map((o) => o.id),
  );
  apis.setLearned(name, (l) => {
    l.summary = summary;
    l.status = "pending";
  });
  const tested = keep
    .map((o) => api.learned.tested[o.id]!.at)
    .sort()
    .at(-1)!;
  const profile = {
    name,
    title: api.title,
    summary,
    baseUrl: api.base ?? "",
    auth: api.auth.type,
    docs: api.learned.docs,
    operations: keep.map((o) => ({ id: o.id, method: o.method.toUpperCase(), path: o.path, summary: o.summary })),
    spec: `apis/${name}.yaml`,
    version: api.learned.version,
    tested,
  };
  const inbox = ctx.provided("memoryInbox");
  const r = inbox ? inbox.proposeApi(profile, w) : null;
  // without agent memory there is no inbox: it is kept at once
  if (!r)
    apis.setLearned(name, (l) => {
      l.status = "accepted";
      l.accepted ??= new Date().toISOString();
    });
  await apis.load();
  const dropped = api.ops.length - keep.length;
  const where =
    r?.status === "pending"
      ? "It waits in the memory inbox: once the user accepts it, chats that name it get these operations as tools."
      : "It is kept: chats that name it get these operations as tools.";
  return {
    content: `Saved ${api.title} with ${keep.length} operation(s) (${keep.map((o) => o.id).join(", ")})${dropped ? `; ${dropped} that didn't work were left out` : ""}. ${where}`,
    summary: `Saved ${api.title}: ${keep.length} operation(s)${r?.status === "pending" ? ", waiting in the memory inbox" : ""}`,
  };
}

/**
 * before_tool, for the API tools and api_call: a call to this Mac or the local network asks first,
 * reads too, unless the API is allowed to ("Always for this API" sets `local: true` in apis.yaml);
 * through api_call, a call that changes something asks first (as the API's own tools do).
 */
export async function gateApiCall(
  apis: Apis,
  policies: Record<string, string>,
  call: { name: string; arguments: Record<string, unknown> },
  kind: (url: string) => Promise<"local" | "public"> = hostKind,
): Promise<ToolVerdict | undefined> {
  const api = apis.apiFor(call.name, call.arguments);
  if (!api) return undefined;
  const asks: string[] = [];
  if (call.name === "api_call") {
    const o = apis.learnedApi(api.name)?.ops.find((x) => x.id === str(call.arguments.operation));
    if (!o) return undefined;
    const policy = policies[o.tool];
    if (policy === "deny") return { block: `${api.name}'s ${o.id} is turned off in Settings → APIs.` };
    if (policy === "ask" || (!policy && !reads(o.method))) asks.push(`${api.name}: ${o.method.toUpperCase()} ${o.path} changes something at the service`);
  }
  let local = false;
  if (api.base && !api.local) {
    try {
      local = (await kind(api.base)) === "local";
    } catch {
      local = true; // an address that can't be read asks
    }
  }
  if (local) asks.push(`${api.name} calls ${hostOf(api.base!)}, on this Mac or your local network`);
  if (!asks.length) return undefined;
  return {
    ask: asks.join("; "),
    ...(local ? { always: { label: "Always for this API", allow: () => apis.allowLocal(api.name) } } : {}),
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
