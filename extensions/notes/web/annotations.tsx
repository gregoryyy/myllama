// Highlights and notes in messages, tags and a colour on chats (ROAD.md §3 M23).
// A highlight is stored as the quoted text and which occurrence of it in its message, so it survives
// re-rendering; it is painted with the CSS Custom Highlight API, which leaves React's DOM alone.
// Select text in a message to highlight it; click a highlight to add or change its note and tags.
import { CHAT_COLORS, type ChatColor, type Conversation } from "@myllama/core";
import type { Annotation } from "../types.ts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { IconDownload, IconHighlighter, IconTag, IconTrash } from "@myllama/ui/icons";
import { navigate } from "@myllama/ui/router";
import { useDismiss } from "@myllama/ui/useDismiss";
import { api } from "./api.ts";

export const colorDot: Record<ChatColor, string> = {
  yellow: "bg-yellow-400",
  green: "bg-green-500",
  blue: "bg-sky-500",
  pink: "bg-pink-500",
  purple: "bg-violet-500",
};
export const colorBar: Record<ChatColor, string> = {
  yellow: "border-l-yellow-400",
  green: "border-l-green-500",
  blue: "border-l-sky-500",
  pink: "border-l-pink-500",
  purple: "border-l-violet-500",
};

/** The parts of a message that can be highlighted: the answer text, the user's bubble. */
const REGION = ".answer, [data-hl]";

interface MessageText {
  text: string;
  nodes: Text[];
  starts: number[];
}

function messageText(el: Element): MessageText {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = "";
  for (const region of el.querySelectorAll(REGION)) {
    const w = document.createTreeWalker(region, NodeFilter.SHOW_TEXT, {
      // not the labels of buttons inside an answer (copy, run…)
      acceptNode: (n) => (n.parentElement?.closest("button, [data-no-hl]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
      starts.push(text.length);
      nodes.push(t);
      text += t.data;
    }
  }
  return { text, nodes, starts };
}

/** Where a boundary point falls in the message's text. */
function indexOf(mt: MessageText, container: Node, offset: number): number {
  const at = document.createRange();
  at.setStart(container, offset);
  for (let i = 0; i < mt.nodes.length; i++) {
    const t = mt.nodes[i]!;
    if (t === container) return mt.starts[i]! + offset;
    if (at.comparePoint(t, 0) >= 0) return mt.starts[i]!;
  }
  return mt.text.length;
}

function boundary(mt: MessageText, pos: number, end: boolean): [Text, number] | null {
  for (let i = 0; i < mt.nodes.length; i++) {
    const s = mt.starts[i]!;
    const len = mt.nodes[i]!.data.length;
    if (end ? pos > s && pos <= s + len : pos >= s && pos < s + len) return [mt.nodes[i]!, pos - s];
  }
  return null;
}

function nthIndex(text: string, quote: string, n: number): number {
  let at = -1;
  for (let i = 0; i <= n; i++) {
    at = text.indexOf(quote, at + 1);
    if (at < 0) return i === 0 ? -1 : text.indexOf(quote);
  }
  return at;
}

function rangeFor(el: Element, a: Pick<Annotation, "quote" | "occurrence">): Range | null {
  const mt = messageText(el);
  const at = nthIndex(mt.text, a.quote, a.occurrence);
  if (at < 0) return null;
  const s = boundary(mt, at, false);
  const e = boundary(mt, at + a.quote.length, true);
  if (!s || !e) return null;
  const r = document.createRange();
  r.setStart(s[0], s[1]);
  r.setEnd(e[0], e[1]);
  return r;
}

const nodeElement = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest('[id^="node-"]') ?? null;

/** The selection as a highlight to save, or null when it isn't inside one message's text. */
function selectionDraft(): { nodeId: string; quote: string; occurrence: number; rect: DOMRect } | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const el = nodeElement(range.startContainer);
  if (!el || el !== nodeElement(range.endContainer) || !el.querySelector(REGION)) return null;
  const mt = messageText(el);
  let s = indexOf(mt, range.startContainer, range.startOffset);
  let e = indexOf(mt, range.endContainer, range.endOffset);
  while (s < e && /\s/.test(mt.text[s]!)) s++;
  while (e > s && /\s/.test(mt.text[e - 1]!)) e--;
  // whole words: a selection that starts or ends inside a word takes all of it
  const word = /[\p{L}\p{N}_]/u;
  while (s > 0 && s < e && word.test(mt.text[s - 1]!) && word.test(mt.text[s]!)) s--;
  while (e < mt.text.length && e > s && word.test(mt.text[e]!) && word.test(mt.text[e - 1]!)) e++;
  const quote = mt.text.slice(s, e);
  if (quote.length < 2 || quote.length > 5000) return null;
  let occurrence = 0;
  for (let i = mt.text.indexOf(quote); i >= 0 && i < s; i = mt.text.indexOf(quote, i + 1)) occurrence++;
  return { nodeId: el.id.slice("node-".length), quote, occurrence, rect: range.getBoundingClientRect() };
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const d = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  const p = document.caretPositionFromPoint?.(x, y);
  if (p) return { node: p.offsetNode, offset: p.offset };
  const r = d.caretRangeFromPoint?.(x, y);
  return r ? { node: r.startContainer, offset: r.startOffset } : null;
}

const parseTags = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#+/, ""))
    .filter(Boolean);

/** Space- or comma-separated tags, suggesting the ones you already use. */
export function TagsInput({
  value,
  onChange,
  onEnter,
  autoFocus,
  label = "Tags",
}: {
  value: string;
  onChange: (v: string) => void;
  onEnter?: () => void;
  autoFocus?: boolean;
  label?: string;
}) {
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.tags });
  const listId = useRef(`tags-${Math.random().toString(36).slice(2)}`).current;
  const head = value.replace(/[^\s,]*$/, "");
  return (
    <>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && onEnter?.()}
        autoFocus={autoFocus}
        list={listId}
        placeholder="tags, e.g. todo travel"
        aria-label={label}
        className="w-full rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700"
      />
      <datalist id={listId}>
        {tags.map((t) => (
          <option key={t.tag} value={`${head}${t.tag} `} />
        ))}
      </datalist>
    </>
  );
}

function Swatches({ value, onPick, none }: { value: ChatColor | null; onPick: (c: ChatColor | null) => void; none?: boolean }) {
  return (
    <div className="flex items-center gap-1.5">
      {CHAT_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          title={c}
          aria-label={`${c}`}
          aria-pressed={value === c}
          onClick={() => onPick(c)}
          className={`size-5 rounded-full ${colorDot[c]} ${value === c ? "ring-2 ring-neutral-900 ring-offset-2 ring-offset-white dark:ring-white dark:ring-offset-neutral-900" : "opacity-80 hover:opacity-100"}`}
        />
      ))}
      {none && (
        <button
          type="button"
          onClick={() => onPick(null)}
          aria-pressed={value === null}
          className={`ml-1 rounded px-1.5 text-xs ${value === null ? "font-medium" : "text-neutral-500 hover:underline"}`}
        >
          None
        </button>
      )}
    </div>
  );
}

type Pop =
  | { mode: "new"; nodeId: string; quote: string; occurrence: number; top: number; left: number }
  | { mode: "edit"; id: string; top: number; left: number; focusNote?: boolean };

/** Paints a chat's highlights and offers highlighting on selection. Render it inside the scroll container. */
export function HighlightLayer({ conversationId, container }: { conversationId: string; container: RefObject<HTMLDivElement | null> }) {
  const qc = useQueryClient();
  const key = ["annotations", { conversationId }];
  const { data: list = [] } = useQuery({ queryKey: key, queryFn: () => api.annotations({ conversationId }) });
  const ranges = useRef<{ id: string; range: Range }[]>([]);
  const [pop, setPop] = useState<Pop | null>(null);

  // paint, and paint again whenever the messages re-render
  useEffect(() => {
    const el = container.current;
    if (!el || typeof CSS === "undefined" || !("highlights" in CSS)) return;
    const paint = () => {
      const by = new Map<ChatColor, Range[]>();
      ranges.current = [];
      for (const a of list) {
        const node = document.getElementById(`node-${a.nodeId}`);
        const r = node && el.contains(node) ? rangeFor(node, a) : null;
        if (!r) continue;
        ranges.current.push({ id: a.id, range: r });
        by.set(a.color, [...(by.get(a.color) ?? []), r]);
      }
      for (const c of CHAT_COLORS) CSS.highlights.set(`ml-${c}`, new Highlight(...(by.get(c) ?? [])));
    };
    paint();
    let t: ReturnType<typeof setTimeout> | undefined;
    const mo = new MutationObserver(() => {
      clearTimeout(t);
      t = setTimeout(paint, 120);
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      mo.disconnect();
      clearTimeout(t);
      for (const c of CHAT_COLORS) CSS.highlights.delete(`ml-${c}`);
    };
  }, [list, container]);

  // selecting text offers a highlight; clicking a highlight opens its note
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const place = (rect: DOMRect) => {
      const box = el.getBoundingClientRect();
      return { top: rect.bottom - box.top + el.scrollTop + 6, left: Math.max(8, Math.min(rect.left - box.left, box.width - 300)) };
    };
    const onUp = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest("[data-hl-pop]")) return;
      setTimeout(() => {
        const d = selectionDraft();
        if (d) {
          setPop({ mode: "new", nodeId: d.nodeId, quote: d.quote, occurrence: d.occurrence, ...place(d.rect) });
          return;
        }
        if (!window.getSelection()?.isCollapsed) return;
        const c = caretAt(e.clientX, e.clientY);
        const hit = c && ranges.current.find((x) => x.range.isPointInRange(c.node, c.offset));
        if (hit) setPop({ mode: "edit", id: hit.id, ...place(hit.range.getBoundingClientRect()) });
      }, 0);
    };
    el.addEventListener("mouseup", onUp);
    return () => el.removeEventListener("mouseup", onUp);
  }, [container]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the popover closes when another chat opens
  useEffect(() => setPop(null), [conversationId]);

  const changed = () => {
    void qc.invalidateQueries({ queryKey: ["annotations"] });
    void qc.invalidateQueries({ queryKey: ["tags"] });
  };
  const create = async (p: Extract<Pop, { mode: "new" }>, color: ChatColor, focusNote: boolean) => {
    window.getSelection()?.removeAllRanges();
    const a = await api.addAnnotation({ conversationId, nodeId: p.nodeId, quote: p.quote, occurrence: p.occurrence, color });
    qc.setQueryData<Annotation[]>(key, (l = []) => [...l, a]);
    changed();
    setPop({ mode: "edit", id: a.id, top: p.top, left: p.left, focusNote });
  };

  if (!pop) return null;
  const current = pop.mode === "edit" ? list.find((a) => a.id === pop.id) : undefined;
  if (pop.mode === "edit" && !current) return null;
  return (
    <div
      data-hl-pop
      style={{ top: pop.top, left: pop.left }}
      className="absolute z-30 w-72 rounded-xl border border-neutral-200 bg-white p-2 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
    >
      {pop.mode === "new" ? (
        <NewBar
          onPick={(c) => void create(pop, c, false).catch((e: Error) => alert(`Couldn't save the highlight: ${e.message}`))}
          onNote={() => void create(pop, "yellow", true).catch((e: Error) => alert(`Couldn't save the highlight: ${e.message}`))}
          onClose={() => setPop(null)}
        />
      ) : (
        <EditNote key={current!.id} a={current!} focusNote={pop.focusNote} onClose={() => setPop(null)} onChanged={changed} />
      )}
    </div>
  );
}

function NewBar({ onPick, onNote, onClose }: { onPick: (c: ChatColor) => void; onNote: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, true, onClose, { escape: true });
  return (
    <div ref={ref} className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1 text-xs text-neutral-500">
        <IconHighlighter size={14} /> Highlight
      </span>
      <Swatches value={null} onPick={(c) => c && onPick(c)} />
      <button type="button" onClick={onNote} className="rounded-lg px-2 py-0.5 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800">
        Note…
      </button>
    </div>
  );
}

function EditNote({ a, focusNote, onClose, onChanged }: { a: Annotation; focusNote?: boolean; onClose: () => void; onChanged: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState(a.note);
  const [tags, setTags] = useState(a.tags.join(" "));
  const [color, setColor] = useState(a.color);
  const saveAndClose = () => {
    const nextTags = parseTags(tags);
    if (note !== a.note || nextTags.join(" ") !== a.tags.join(" ")) {
      void api
        .patchAnnotation(a.id, { note, tags: nextTags })
        .then(onChanged)
        .catch((e: Error) => alert(`Couldn't save the note: ${e.message}`));
    }
    onClose();
  };
  useDismiss(ref, true, saveAndClose, { escape: true });
  useLayoutEffect(() => {
    if (focusNote) noteRef.current?.focus();
  }, [focusNote]);
  return (
    <div ref={ref} className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <Swatches
          value={color}
          onPick={(c) => {
            if (!c) return;
            setColor(c);
            void api.patchAnnotation(a.id, { color: c }).then(onChanged);
          }}
        />
        <button
          type="button"
          title="Remove the highlight and its note"
          aria-label="Remove highlight"
          onClick={() => {
            void api.deleteAnnotation(a.id).then(onChanged);
            onClose();
          }}
          className="rounded p-1 text-neutral-500 hover:text-red-600"
        >
          <IconTrash size={14} />
        </button>
      </div>
      <textarea
        ref={noteRef}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveAndClose();
        }}
        rows={3}
        placeholder="A note on this passage"
        aria-label="Note"
        className="w-full resize-y rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700"
      />
      <TagsInput value={tags} onChange={setTags} onEnter={saveAndClose} />
      <div className="flex justify-end">
        <button
          type="button"
          onClick={saveAndClose}
          className="rounded-lg bg-neutral-900 px-3 py-1 text-xs text-white dark:bg-neutral-100 dark:text-neutral-900"
        >
          Done
        </button>
      </div>
    </div>
  );
}

/** The chat's tags and colour, in the header; and its export with highlights. */
export function ChatLabelMenu({ conversation }: { conversation: Conversation }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [tags, setTags] = useState((conversation.tags ?? []).join(" "));
  const ref = useRef<HTMLDivElement>(null);
  const { data: notes = [] } = useQuery({
    queryKey: ["annotations", { conversationId: conversation.id }],
    queryFn: () => api.annotations({ conversationId: conversation.id }),
  });
  useEffect(() => setTags((conversation.tags ?? []).join(" ")), [conversation.tags]);
  const save = async (patch: { tags?: string[]; color?: ChatColor | null }) => {
    await api.patchConversation(conversation.id, patch).catch((e: Error) => alert(`Couldn't save: ${e.message}`));
    void qc.invalidateQueries({ queryKey: ["conversations"] });
    void qc.invalidateQueries({ queryKey: ["conversation", conversation.id] });
    void qc.invalidateQueries({ queryKey: ["tags"] });
  };
  const saveTags = () => {
    const next = parseTags(tags);
    if (next.join(" ") !== (conversation.tags ?? []).join(" ")) void save({ tags: next });
  };
  useDismiss(
    ref,
    open,
    () => {
      saveTags();
      setOpen(false);
    },
    { escape: true },
  );
  const n = conversation.tags?.length ?? 0;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => {
          if (open) saveTags();
          setOpen((o) => !o);
        }}
        title={n ? `Tags: ${conversation.tags!.map((t) => `#${t}`).join(" ")}` : "Tags, colour and notes for this chat"}
        className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
      >
        {conversation.color ? <span className={`size-2.5 rounded-full ${colorDot[conversation.color]}`} /> : <IconTag size={14} />}
        {n > 0 && (
          <span className="max-w-[8rem] truncate">
            #{conversation.tags![0]}
            {n > 1 ? ` +${n - 1}` : ""}
          </span>
        )}
        {notes.length > 0 && (
          <span className="tabular-nums">
            · {notes.length} note{notes.length === 1 ? "" : "s"}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-8 z-30 flex w-72 flex-col gap-2 rounded-xl border border-neutral-200 bg-white p-3 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          <div className="text-xs font-medium text-neutral-500">Colour</div>
          <Swatches value={conversation.color ?? null} none onPick={(c) => void save({ color: c })} />
          <div className="mt-1 text-xs font-medium text-neutral-500">Tags</div>
          <TagsInput value={tags} onChange={setTags} onEnter={saveTags} label="Chat tags" />
          <p className="text-xs text-neutral-500">Select text in a message to highlight it and add a note.</p>
          <div className="flex items-center justify-between border-t border-neutral-100 pt-2 dark:border-neutral-800">
            <a
              href={api.chatExportUrl(conversation.id)}
              download
              className="flex items-center gap-1 text-xs text-neutral-600 hover:underline dark:text-neutral-300"
            >
              <IconDownload size={13} /> Export with notes
            </a>
            <a
              href="/notes"
              onClick={(e) => {
                e.preventDefault();
                setOpen(false);
                navigate("/notes");
              }}
              className="text-xs text-neutral-600 hover:underline dark:text-neutral-300"
            >
              All notes
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
