// Entities in answers (ROAD.md M43): names the chat's knowledge graph knows are underlined where an
// answer first uses them; hovering shows what the graph says (type, description, closest relations,
// where it was found), and a click opens the graph around it beside the chat.
import type { AnswerMark, ChatSlotProps, MessageSlotProps } from "@myllama/extension-api/web";
import { onServerEvent } from "@myllama/ui/events";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { marksApi, type EntityMark } from "./api.ts";

const words = (s: string) => s.replace(/_/g, " ");

function EntityCard({ e }: { e: EntityMark }) {
  return (
    <>
      <span className="mdl-cite-title">
        {e.label} <span className="mdl-cite-host">· {words(e.type)}</span>
      </span>
      {e.description && <span>{e.description}</span>}
      {!!e.related.length && (
        <span className="mdl-cite-host">
          {e.related.map((r, i) => (
            <span key={i}>
              {i ? "; " : ""}
              {r.direction === "out" ? `${words(r.predicate)} ${r.other}` : `${r.other} ${words(r.predicate)} it`}
            </span>
          ))}
        </span>
      )}
      {e.places.map((p, i) => (
        <a key={i} href={p.url} className="mdl-cite-snippet" title={p.snippet} onClick={(ev) => ev.stopPropagation()}>
          found in {p.title}
        </a>
      ))}
      <span className="mdl-cite-host">Click for the graph around it</span>
    </>
  );
}

export function useGraphChat(p: ChatSlotProps) {
  const qc = useQueryClient();
  const answers = p.path.filter((n) => n.role === "assistant" && !n.error);
  const ids = answers.map((n) => n.id).join(",");
  const marks = useQuery({
    queryKey: ["kg-marks", p.conversationId, p.projectId, ids],
    // after an answer is written, not while it is
    enabled: !!p.conversationId && !!answers.length && !p.busy,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: () =>
      marksApi.marks(
        p.projectId,
        answers.map((n) => ({ id: n.id, text: p.answerText(n.id) ?? "" })).filter((t) => t.text),
      ),
  });
  useEffect(() => onServerEvent((ev) => ev.type === "graph_changed" && void qc.invalidateQueries({ queryKey: ["kg-marks"] })), [qc]);
  const graph = marks.data?.graph ?? null;
  // stable per answer, so its text is drawn again only when its marks change
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  const byNode = useMemo(() => {
    const out: Record<string, AnswerMark[]> = {};
    for (const [node, list] of Object.entries(marks.data?.marks ?? {})) {
      if (!list.length) continue;
      out[node] = list.map((e) => ({
        key: e.id,
        names: e.names,
        label: `${e.label}, ${words(e.type)}: from the knowledge graph`,
        card: <EntityCard e={e} />,
        onOpen: graph
          ? () =>
              void marksApi
                .around(graph, e, p.conversationId)
                .then((d) => p.openDocument(d.id))
                .catch((err: Error) => p.notify(`Couldn't show the graph: ${err.message}`, "error"))
          : undefined,
      }));
    }
    return out;
  }, [marks.data, graph]);
  return {
    message: (m: MessageSlotProps) => {
      const list = m.live ? undefined : byNode[m.node.id];
      return list ? { marks: list } : null;
    },
  };
}
