// The two tools that let a chat answer from the knowledge graph (ROAD.md M15): graph_search finds
// entities, graph_neighbors reads how one relates to others; both cite where the library says so.
import type { WebSource } from "@myllama/core";
import type { BuiltIn, ExtensionContext } from "@myllama/extension-api/server";
import { fileNamer } from "./fileNames.ts";
import type { FileName } from "./outputs.ts";
import { sourceUrl } from "./sources.ts";
import type { GraphStore, Mention } from "./store.ts";

/** A mention as an answer source, numbered [n] in the chat's sources. */
function cite(m: Mention, name: FileName, sources: WebSource[]): number {
  const src: WebSource = {
    title: `${name(m.fileId)}${m.page ? `, p. ${m.page}` : ""}`,
    url: sourceUrl(m.fileId, m.page, m.quote),
    snippet: m.quote,
  };
  // one source per file and page: the first quote found there is where its link opens
  let n = sources.findIndex((s) => s.title === src.title && s.url.split("?")[0] === src.url.split("?")[0]) + 1;
  if (!n) {
    sources.push(src);
    n = sources.length;
  }
  return n;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function graphTools(ctx: Pick<ExtensionContext, "library">, get: () => GraphStore): BuiltIn[] {
  const unavailable = () => (get().stats().entities ? undefined : "the knowledge graph is empty (extract from library files on the Knowledge graph page)");
  return [
    {
      local: true,
      unavailable,
      info: {
        name: "graph_search",
        title: "Graph search",
        description: "The model looks up entities in the knowledge graph built from your library, with sources.",
      },
      def: {
        name: "graph_search",
        description:
          "Find entities (people, organizations, concepts, methods, terms…) in the knowledge graph extracted from the user's library, by name or words of their description, optionally of one type. Returns each entity's type, description, other names and numbered sources [n]. Use graph_neighbors next to see how an entity relates to others.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "a name or a few words" },
            type: {
              type: "string",
              description: "only entities of this type or a narrower one under it (optional)",
            },
          },
          required: ["query"],
        },
      },
      async run(args, tc) {
        const query = str(args.query);
        if (!query)
          return {
            content: "Missing query.",
            summary: "Graph search without a query",
            isError: true,
          };
        const g = get();
        const name = fileNamer(ctx);
        const found = g.search(query, {
          type: str(args.type) || undefined,
          limit: 8,
        });
        const lines = found.map((e) => {
          const refs = g.mentionsOf(e.id, 3).map((m) => `[${cite(m, name, tc.sources)}]`);
          const aka = e.aliases.filter((a) => a !== e.label);
          const rels = g.neighbors(e.id, 100).length;
          return `- ${e.label} (${e.type})${aka.length ? `, also called ${aka.join(", ")}` : ""}: ${e.description ?? "no description"} — ${e.mentions} mention${e.mentions === 1 ? "" : "s"}, ${rels} relation${rels === 1 ? "" : "s"} ${refs.join("")}`;
        });
        return {
          content: lines.length
            ? `Entities in the knowledge graph:\n${lines.join("\n")}`
            : `Nothing in the knowledge graph matches "${query}". Try other words, or library_search for the text.`,
          summary: `Searched the knowledge graph for “${query}” · ${found.length} entit${found.length === 1 ? "y" : "ies"}`,
        };
      },
    },
    {
      local: true,
      unavailable,
      info: {
        name: "graph_neighbors",
        title: "Graph neighbours",
        description: "The model reads how an entity relates to others in the knowledge graph, with the quotes as sources.",
      },
      def: {
        name: "graph_neighbors",
        description:
          "The relations of one entity in the knowledge graph (e.g. X is_a Y, X uses Z), each with the quote from the library that states it as a numbered source [n]. Give the entity's name as graph_search returned it.",
        parameters: {
          type: "object",
          properties: {
            entity: { type: "string", description: "the entity's name" },
          },
          required: ["entity"],
        },
      },
      async run(args, tc) {
        const g = get();
        const asked = str(args.entity);
        const e = g.findByName(asked) ?? g.search(asked, { limit: 1 })[0] ?? null;
        if (!e)
          return {
            content: `No entity called "${asked}" in the knowledge graph. Use graph_search to find it.`,
            summary: `No entity “${asked}” in the graph`,
            isError: true,
          };
        const name = fileNamer(ctx);
        const ns = g.neighbors(e.id, 30);
        const lines = ns.map((n) => {
          const refs = g.mentionsOf(n.id, 2).map((m) => `[${cite(m, name, tc.sources)}]`);
          const fact =
            n.direction === "out"
              ? `${e.label} ${n.predicate.replace(/_/g, " ")} ${n.other.label}`
              : `${n.other.label} ${n.predicate.replace(/_/g, " ")} ${e.label}`;
          return `- ${fact}${n.confidence < 1 ? " (no quote found)" : ""} ${refs.join("")}`;
        });
        return {
          content: `${e.label} (${e.type})${e.description ? `: ${e.description}` : ""}\n${lines.length ? `Relations:\n${lines.join("\n")}` : "No relations to other entities yet."}`,
          summary: `Read the graph around “${e.label}” · ${ns.length} relation${ns.length === 1 ? "" : "s"}`,
        };
      },
    },
  ];
}
