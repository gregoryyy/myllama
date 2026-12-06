// The `graph` canvas document (ROAD.md M15): a snapshot of the knowledge graph drawn with Cytoscape.js.
// Filter by type, click an entity to read where it was found (opens the library file at its page), and
// expand its neighbours from the live graph.
import { useQuery } from "@tanstack/react-query";
import cytoscape, { type Core, type ElementDefinition } from "cytoscape";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DocumentViewProps } from "@myllama/extension-api/web";
import { api, type Entity } from "./api.ts";

interface GraphDoc {
  version: 1;
  title: string;
  nodes: Array<{
    id: string;
    label: string;
    type: string;
    description: string | null;
    mentions: number;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    predicate: string;
    confidence: number;
  }>;
  /** the graph and snapshot it was made from (M16); older documents have none: the graph chats use */
  source?: { graph: string; snapshot: string | null; description: string };
}

/** Colours for entity types, in order of how many there are (Okabe–Ito, readable with colour blindness); the rest grey. */
const PALETTE = ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#56B4E9", "#D55E00", "#B8A200", "#7F7F7F"];
const OTHER = "#A3A3A3";

function parseDoc(content: string): GraphDoc | null {
  try {
    const d = JSON.parse(content) as GraphDoc;
    return Array.isArray(d.nodes) && Array.isArray(d.edges) ? d : null;
  } catch {
    return null;
  }
}

/** One mention per file and page (the first), so a page that names a thing often shows once. */
export function byPlace<T extends { fileId: number; page: number | null }>(ms: T[]): T[] {
  const seen = new Set<string>();
  return ms.filter((m) => {
    const k = `${m.fileId}:${m.page ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const dark = () => document.documentElement.classList.contains("dark") || window.matchMedia?.("(prefers-color-scheme: dark)").matches;

const nodeEl = (n: Pick<Entity, "id" | "label" | "type" | "mentions">): ElementDefinition => ({
  data: {
    id: n.id,
    label: n.label,
    type: n.type,
    size: 18 + Math.min(30, Math.log2(1 + n.mentions) * 6),
  },
});
const edgeEl = (e: { id: string; source: string; target: string; predicate: string; confidence: number }): ElementDefinition => ({
  data: {
    id: e.id,
    source: e.source,
    target: e.target,
    label: e.predicate.replace(/_/g, " "),
    weak: e.confidence < 1 ? 1 : 0,
  },
});

export function GraphView({ content, streaming }: DocumentViewProps) {
  const doc = useMemo(() => parseDoc(content), [content]);
  const box = useRef<HTMLDivElement>(null);
  const cy = useRef<Core | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [note, setNote] = useState<string | null>(null);

  const types = useMemo(() => {
    const n = new Map<string, number>();
    for (const x of doc?.nodes ?? []) n.set(x.type, (n.get(x.type) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }, [doc]);
  const color = (t: string) => PALETTE[types.indexOf(t)] ?? OTHER;

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    if (!box.current || !doc) return;
    const ink = dark() ? "#e5e5e5" : "#262626";
    const line = dark() ? "#525252" : "#c4c4c4";
    const c = cytoscape({
      container: box.current,
      elements: [...doc.nodes.map(nodeEl), ...doc.edges.map(edgeEl)],
      wheelSensitivity: 0.3,
      style: [
        {
          selector: "node",
          style: {
            "background-color": (n: cytoscape.NodeSingular) => color(n.data("type") as string),
            width: "data(size)",
            height: "data(size)",
            label: "data(label)",
            color: ink,
            "font-size": 10,
            "text-valign": "bottom",
            "text-margin-y": 3,
            "text-wrap": "ellipsis",
            "text-max-width": "120px",
            "border-width": 2,
            "border-color": dark() ? "#171717" : "#ffffff",
          },
        },
        {
          selector: "node:selected",
          style: { "border-color": ink, "border-width": 3 },
        },
        {
          selector: "node.found",
          style: { "border-color": "#D55E00", "border-width": 4 },
        },
        {
          selector: "edge",
          style: {
            width: 1.5,
            "line-color": line,
            "target-arrow-color": line,
            "target-arrow-shape": "triangle",
            "arrow-scale": 0.8,
            "curve-style": "bezier",
            label: "data(label)",
            "font-size": 8,
            color: dark() ? "#a3a3a3" : "#737373",
            "text-rotation": "autorotate",
            "text-background-color": dark() ? "#171717" : "#ffffff",
            "text-background-opacity": 0.8,
            "text-background-padding": "1px",
          },
        },
        { selector: "edge[weak = 1]", style: { "line-style": "dashed" } },
      ],
      layout: {
        name: "cose",
        animate: false,
        nodeRepulsion: () => 9000,
        idealEdgeLength: () => 90,
        padding: 20,
      },
    });
    c.on("tap", "node", (e) => {
      setSelected(e.target.id() as string);
      setNote(null);
    });
    c.on("tap", (e) => {
      if (e.target === c) setSelected(null);
    });
    cy.current = c;
    return () => {
      c.destroy();
      cy.current = null;
    };
  }, [doc]);

  // types switched off
  // biome-ignore lint/correctness/useExhaustiveDependencies: applied again when a new graph is drawn
  useEffect(() => {
    cy.current?.nodes().forEach((n) => {
      n.style("display", hidden.has(n.data("type") as string) ? "none" : "element");
    });
  }, [hidden, doc]);

  // find by name
  useEffect(() => {
    const c = cy.current;
    if (!c) return;
    c.nodes().removeClass("found");
    const q = find.trim().toLowerCase();
    if (!q) return;
    const hit = c.nodes().filter((n) => (n.data("label") as string).toLowerCase().includes(q));
    hit.addClass("found");
    if (hit.length) c.animate({ fit: { eles: hit, padding: 80 } }, { duration: 300 });
  }, [find]);

  const detail = useQuery({
    queryKey: ["kg-entity", selected, doc?.source?.graph ?? "", doc?.source?.snapshot ?? ""],
    queryFn: () => api.entity(selected!, { graph: doc?.source?.graph ?? null, snapshot: doc?.source?.snapshot ?? null }),
    enabled: !!selected,
  });

  const expand = () => {
    const c = cy.current;
    const d = detail.data;
    if (!c || !d) return;
    const add: ElementDefinition[] = [];
    for (const r of d.relations) {
      if (!c.getElementById(r.other.id).length) add.push(nodeEl(r.other));
      if (!c.getElementById(r.id).length)
        add.push(
          edgeEl({
            id: r.id,
            source: r.direction === "out" ? d.entity.id : r.other.id,
            target: r.direction === "out" ? r.other.id : d.entity.id,
            predicate: r.predicate,
            confidence: r.confidence,
          }),
        );
    }
    if (!add.length) {
      setNote("All its relations are already shown.");
      return;
    }
    setNote(`Added ${add.filter((x) => !x.data.source).length} entities.`);
    const added = c.add(add);
    c.elements().not(added).lock();
    const at = c.getElementById(d.entity.id).position();
    added.nodes().positions(() => ({
      x: at.x + Math.random() * 40 - 20,
      y: at.y + Math.random() * 40 - 20,
    }));
    c.layout({
      name: "cose",
      animate: false,
      fit: false,
      nodeRepulsion: () => 9000,
      idealEdgeLength: () => 90,
    })
      .one("layoutstop", () => c.elements().unlock())
      .run();
  };

  if (!doc) return <div className="p-6 text-sm text-neutral-500">{streaming ? "Writing…" : "This graph document isn't valid JSON."}</div>;
  return (
    <div className="flex h-full min-h-[28rem] flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-neutral-200 px-3 py-2 text-xs dark:border-neutral-800">
        <span className="mr-1 text-neutral-500">
          {doc.nodes.length} entities · {doc.edges.length} relations
          {doc.source && <span title={doc.source.description}> · {doc.source.description.replace(/^From the /, "").replace(/\.$/, "")}</span>}
        </span>
        {types.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={!hidden.has(t)}
            onClick={() => setHidden((h) => (h.has(t) ? new Set([...h].filter((x) => x !== t)) : new Set([...h, t])))}
            className={`flex items-center gap-1 rounded-full border px-2 py-0.5 ${hidden.has(t) ? "border-neutral-200 text-neutral-400 line-through dark:border-neutral-800" : "border-neutral-300 dark:border-neutral-700"}`}
          >
            <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: color(t) }} />
            {t.replace(/_/g, " ")}
          </button>
        ))}
        <input
          value={find}
          onChange={(e) => setFind(e.target.value)}
          placeholder="Find"
          aria-label="Find an entity"
          className="ml-auto w-32 rounded-md border border-neutral-200 bg-transparent px-2 py-0.5 dark:border-neutral-700"
        />
        <button
          type="button"
          onClick={() => cy.current?.fit(undefined, 20)}
          className="rounded-md border border-neutral-200 px-2 py-0.5 dark:border-neutral-700"
        >
          Fit
        </button>
      </div>
      <div className="relative flex-1">
        {/* cytoscape sets the container's position itself, so its size comes from inline styles */}
        <div ref={box} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} aria-label={`Graph: ${doc.title}`} role="img" />
        {selected && (
          <aside className="absolute right-2 top-2 bottom-2 w-72 overflow-y-auto rounded-xl border border-neutral-200 bg-white/95 p-3 text-sm shadow-sm dark:border-neutral-800 dark:bg-neutral-900/95">
            {detail.isLoading && <p className="text-neutral-500">Loading…</p>}
            {detail.error && <p className="text-red-600">{(detail.error as Error).message}</p>}
            {detail.data && (
              <>
                <div className="flex items-start gap-2">
                  <div className="flex-1">
                    <div className="font-medium">{detail.data.entity.label}</div>
                    <div className="text-xs text-neutral-500">
                      {detail.data.entity.type.replace(/_/g, " ")}
                      {detail.data.entity.aliases.filter((a) => a !== detail.data.entity.label).length
                        ? ` · also ${detail.data.entity.aliases.filter((a) => a !== detail.data.entity.label).join(", ")}`
                        : ""}
                    </div>
                  </div>
                  <button type="button" aria-label="Close" onClick={() => setSelected(null)} className="text-neutral-400 hover:text-neutral-700">
                    ×
                  </button>
                </div>
                {detail.data.entity.description && <p className="mt-2">{detail.data.entity.description}</p>}
                <button type="button" onClick={expand} className="mt-2 rounded-md border border-neutral-300 px-2 py-0.5 text-xs dark:border-neutral-700">
                  Show its {detail.data.relations.length} relation
                  {detail.data.relations.length === 1 ? "" : "s"}
                </button>
                {note && <p className="mt-1 text-xs text-neutral-500">{note}</p>}
                <h3 className="mt-3 text-xs font-medium text-neutral-500">Found in</h3>
                <ul className="mt-1 flex flex-col gap-2">
                  {byPlace(detail.data.mentions)
                    .slice(0, 12)
                    .map((m) => (
                      <li key={m.id}>
                        <a href={m.url} target="_blank" rel="noreferrer" className="text-xs text-blue-700 hover:underline dark:text-blue-400">
                          {m.file}
                          {m.page ? `, p. ${m.page}` : ""}
                        </a>
                        <div className="text-xs text-neutral-600 dark:text-neutral-400">{m.quote}</div>
                      </li>
                    ))}
                </ul>
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
