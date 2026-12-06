// Privacy: names from ~/.myllama/pseudonyms.yaml and identifiers found by pattern (emails, phone
// numbers…) are replaced by placeholders ([PERSON_1], [EMAIL_1]) before a chat's text goes to an online
// model, and answers are translated back. The chat header menu has a switch for each per chat;
// Settings → Privacy keeps the list and the patterns; a local model can suggest names.
import type { MaskPatterns, PrivacySwitches, PseudonymEntry, PseudonymKind, PseudonymSuggestion } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { FileEditor } from "../canvas/FileEditor.tsx";
import { IconChevronDown, IconShield } from "../ui/icons.tsx";
import { btnPrimarySm as btnPrimary, btnSm as btn } from "../ui/ui.tsx";
import { useDismiss } from "../../hooks/useDismiss.ts";
import { FoundNamesSection, useNameDetection } from "./FoundNames.tsx";

const input =
  "rounded-lg border border-neutral-200 bg-white px-2 py-1 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900";
const KIND_LABEL: Record<PseudonymKind, string> = { person: "person", org: "organization", place: "place", other: "other" };

export function usePseudonyms() {
  return useQuery({ queryKey: ["pseudonyms"], queryFn: api.pseudonyms, staleTime: 30_000 });
}

/** Names a local model found: tick the ones to add. */
export function SuggestPanel({ source, onDone }: { source: { conversationId?: string; sha?: string; text?: string }; onDone: () => void }) {
  const qc = useQueryClient();
  const [state, setState] = useState<{ loading: boolean; error?: string; model?: string; list: Array<PseudonymSuggestion & { pick: boolean }> }>({
    loading: true,
    list: [],
  });
  const key = JSON.stringify(source);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    let live = true;
    setState({ loading: true, list: [] });
    api
      .suggestPseudonyms(source)
      .then((r) => live && setState({ loading: false, model: r.model, list: r.suggestions.map((s) => ({ ...s, pick: !s.known })) }))
      .catch((err: Error) => live && setState({ loading: false, error: err.message, list: [] }));
    return () => {
      live = false;
    };
  }, [key]);
  const picked = state.list.filter((s) => s.pick && !s.known);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-2 text-sm dark:border-neutral-700">
      {state.loading && <div className="animate-pulse text-neutral-500">A local model is looking for names…</div>}
      {state.error && <div className="text-red-600">{state.error}</div>}
      {!state.loading && !state.error && state.list.length === 0 && <div className="text-neutral-500">No names found.</div>}
      {state.list.length > 0 && (
        <>
          <div className="text-xs text-neutral-500">Found by {state.model}. Tick the names to replace; they're added to your list.</div>
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {state.list.map((s, i) => (
              <label key={s.name} className={`flex items-start gap-2 ${s.known ? "text-neutral-400" : ""}`}>
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={s.known || s.pick}
                  disabled={s.known}
                  onChange={(e) => setState((st) => ({ ...st, list: st.list.map((x, k) => (k === i ? { ...x, pick: e.target.checked } : x)) }))}
                />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{s.name}</span> <span className="text-xs text-neutral-500">{KIND_LABEL[s.kind]}</span>
                  {s.aliases.length > 0 && <span className="block text-xs text-neutral-500">also: {s.aliases.join(", ")}</span>}
                  {s.known && <span className="block text-xs">already in your list</span>}
                </span>
              </label>
            ))}
          </div>
        </>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          className={btnPrimary}
          disabled={!picked.length}
          onClick={async () => {
            qc.setQueryData(["pseudonyms"], await api.addPseudonyms(picked.map(({ name, aliases, kind }) => ({ name, aliases, kind }))));
            onDone();
          }}
        >
          Add {picked.length || ""}
        </button>
        <button type="button" className={btn} onClick={onDone}>
          Close
        </button>
      </div>
    </div>
  );
}

/** The chat header menu: two switches, names from the list and identifiers by pattern, for online models. */
export function PrivacyMenu({
  value,
  projectDefault,
  onChange,
  conversationId,
  localModel,
  agent,
  disabled,
}: {
  /** the chat's own settings; null: the project's default */
  value: PrivacySwitches;
  projectDefault: { pseudonymize: boolean; mask: boolean };
  onChange: (patch: Partial<PrivacySwitches>) => Promise<void>;
  conversationId: string | null;
  /** the chosen model runs locally (nothing to protect) */
  localModel: boolean;
  /** agent mode with an agent that reads files with its own tools, unmasked (Codex, M30) */
  agent: boolean;
  disabled?: boolean;
}) {
  const names = usePseudonyms();
  const detection = useNameDetection();
  const detecting = !!detection.data && detection.data.engine !== "off";
  const [open, setOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  // open toward the side with room (the header moves left when the canvas is open)
  const [alignLeft, setAlignLeft] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const namesOn = value.pseudonymize ?? projectDefault.pseudonymize;
  const maskOn = value.mask ?? projectDefault.mask;
  const count = names.data?.names.length ?? 0;
  const masked = names.data ? patternNames(names.data.patterns) : [];
  const active = !localModel && ((namesOn && (count > 0 || detecting)) || (maskOn && masked.length > 0));
  const label = namesOn && maskOn ? "Masked" : namesOn ? "Names masked" : maskOn ? "IDs masked" : "Mask";
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setAlignLeft((ref.current?.getBoundingClientRect().right ?? 1000) < 420);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        title={
          namesOn || maskOn
            ? localModel
              ? "Masking is on (this model is local, so nothing is replaced)"
              : `Replaced before sending: ${[namesOn && `${count} names${detecting ? " and names found" : ""}`, maskOn && (masked.join(", ") || "no patterns on")].filter(Boolean).join("; ")}`
            : "Mask names and identifiers (emails, phone numbers, IBANs…) for online models"
        }
        className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs disabled:opacity-50 ${
          active
            ? "bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300"
            : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        }`}
      >
        <IconShield size={14} />
        <span>{label}</span>
        <IconChevronDown size={12} />
      </button>
      {open && (
        <div
          className={`absolute ${alignLeft ? "left-0" : "right-0"} top-8 z-30 flex w-[24rem] max-w-[calc(100vw-2rem)] flex-col gap-2.5 rounded-xl border border-neutral-200 bg-white p-3 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900`}
        >
          <div className="text-xs text-neutral-500">
            Replaced by placeholders before anything goes to an online model (Claude, OpenAI, Codex), including attachments, documents and tool results, and
            blacked out in images (an image that can&apos;t be read stays here); answers show the real values. Local models get everything as it is.
          </div>
          <PrivacySwitch
            title="Names"
            detail={`${count ? `${count} name${count === 1 ? "" : "s"} from your list` : "No names in your list yet"}${
              detecting
                ? `, and names found on this computer (${detection.data?.engine === "worker" ? "GLiNER" : (detection.data?.model ?? "a local model").replace(/^[^:]+:/, "")})`
                : ""
            } → [PERSON_1], [ORG_1]…`}
            checked={namesOn}
            own={value.pseudonymize}
            projectDefault={projectDefault.pseudonymize}
            onChange={(v) => onChange({ pseudonymize: v })}
          />
          <PrivacySwitch
            title="Identifiers"
            detail={masked.length ? `${masked.join(", ")} → [EMAIL_1], [PHONE_1]…` : "No patterns on"}
            checked={maskOn}
            own={value.mask}
            projectDefault={projectDefault.mask}
            onChange={(v) => onChange({ mask: v })}
          />
          <button type="button" className="self-start text-xs text-neutral-500 underline" onClick={() => navigate("/settings/privacy")}>
            Edit names and patterns
          </button>
          {(namesOn || maskOn) && localModel && (
            <div className="text-xs text-amber-700 dark:text-amber-400">The chosen model runs locally, so nothing is masked for it.</div>
          )}
          {(namesOn || maskOn) && agent && (
            <div className="text-xs text-amber-700 dark:text-amber-400">
              Codex reads the folder with its own tools, which can't be turned off: what it reads goes to the model unmasked. Claude Code, Vibe and models that
              call tools read it through myllama&apos;s tools, masked.
            </div>
          )}
          {conversationId &&
            (finding ? (
              <SuggestPanel source={{ conversationId }} onDone={() => setFinding(false)} />
            ) : (
              <button type="button" className={`${btn} self-start`} onClick={() => setFinding(true)}>
                Find names in this chat…
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

/** One of the chat's privacy switches, with a way back to the project's default when it differs. */
function PrivacySwitch(p: {
  title: string;
  detail: string;
  checked: boolean;
  own: boolean | null;
  projectDefault: boolean;
  onChange: (v: boolean | null) => void;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={p.checked} onChange={(e) => p.onChange(e.target.checked)} />
        <span>
          <span className="font-medium">{p.title}</span>
          <span className="block text-xs text-neutral-500">{p.detail}</span>
        </span>
      </label>
      {p.own !== null && p.own !== p.projectDefault && (
        <button type="button" className="ml-6 self-start text-xs text-neutral-500 underline" onClick={() => p.onChange(null)}>
          use the project's default ({p.projectDefault ? "on" : "off"})
        </button>
      )}
    </div>
  );
}

function NameRow({ e }: { e: PseudonymEntry }) {
  const qc = useQueryClient();
  const [aliases, setAliases] = useState((e.aliases ?? []).join(", "));
  useEffect(() => setAliases((e.aliases ?? []).join(", ")), [e.aliases]);
  const save = async (patch: { aliases?: string[]; kind?: PseudonymKind }) => qc.setQueryData(["pseudonyms"], await api.updatePseudonym(e.name, patch));
  return (
    <tr className="border-t border-neutral-100 dark:border-neutral-800">
      <td className="py-1.5 pr-2 font-medium">{e.name}</td>
      <td className="py-1.5 pr-2">
        <input
          value={aliases}
          onChange={(x) => setAliases(x.target.value)}
          onBlur={() =>
            aliases !== (e.aliases ?? []).join(", ") &&
            void save({
              aliases: aliases
                .split(",")
                .map((a) => a.trim())
                .filter(Boolean),
            })
          }
          placeholder="other forms, comma-separated"
          aria-label={`${e.name}: aliases`}
          className={`${input} w-full`}
        />
      </td>
      <td className="py-1.5 pr-2">
        <select value={e.kind} onChange={(x) => void save({ kind: x.target.value as PseudonymKind })} className={input} aria-label={`${e.name}: kind`}>
          {(Object.keys(KIND_LABEL) as PseudonymKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </td>
      <td className="py-1.5 pr-2 font-mono text-xs text-neutral-500">[{e.placeholder}]</td>
      <td className="py-1.5 text-right">
        <button
          type="button"
          className="text-xs text-neutral-400 hover:text-red-600"
          aria-label={`Remove ${e.name}`}
          onClick={async () => qc.setQueryData(["pseudonyms"], await api.deletePseudonym(e.name))}
        >
          Remove
        </button>
      </td>
    </tr>
  );
}

/** Settings → Privacy: the names list, adding, importing, and finding names in text or a file. */
export function PrivacyTab() {
  const qc = useQueryClient();
  const names = usePseudonyms();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PseudonymKind>("person");
  const [paste, setPaste] = useState<string | null>(null);
  const [find, setFind] = useState<{ text: string } | { sha: string } | null>(null);
  const [findText, setFindText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showFile, setShowFile] = useState(false);
  const run = async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const list = names.data?.names ?? [];
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-neutral-500">
        Pseudonymization replaces the names below, and identifiers found by pattern (emails, phone numbers…), with placeholders such as{" "}
        <code className="text-xs">[PERSON_1]</code> or <code className="text-xs">[EMAIL_1]</code> before a chat's text goes to an online model: messages, the
        system prompt, attachments, documents, library passages and tool results. Answers come back with the real values. Turn it on per chat in the chat
        header, or for a project's new chats on the project page. Local models see the real text; web searches leave the placeholders out.
      </p>
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}
      {names.data?.error && <div className="text-sm text-red-600">{names.data.error}</div>}

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim().length < 2) return;
          void run(async () => {
            qc.setQueryData(["pseudonyms"], await api.addPseudonyms([{ name: name.trim(), kind }]));
            setName("");
          });
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Add a name, e.g. Anna Schmidt"
          aria-label="Name"
          className={`${input} min-w-0 flex-1`}
        />
        <select value={kind} onChange={(e) => setKind(e.target.value as PseudonymKind)} className={input} aria-label="Kind">
          {(Object.keys(KIND_LABEL) as PseudonymKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <button type="submit" className={btnPrimary} disabled={name.trim().length < 2}>
          Add
        </button>
        <button type="button" className={btn} onClick={() => setPaste((p) => (p === null ? "" : null))}>
          Import a list…
        </button>
        <button type="button" className={btn} onClick={() => setFind((f) => (f ? null : { text: "" }))}>
          Find names…
        </button>
      </form>

      {paste !== null && (
        <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
          <label className="text-sm" htmlFor="names-paste">
            One name per line; other forms after a semicolon: <code className="text-xs">Anna Schmidt; Anna, Frau Schmidt</code>. A text or CSV file works too.
          </label>
          <textarea id="names-paste" value={paste} onChange={(e) => setPaste(e.target.value)} rows={6} className={`${input} font-mono text-xs`} />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={btnPrimary}
              disabled={!paste.trim()}
              onClick={() =>
                void run(async () => {
                  qc.setQueryData(["pseudonyms"], await api.importPseudonyms(paste));
                  setPaste(null);
                })
              }
            >
              Import
            </button>
            <label className={`${btn} cursor-pointer`}>
              Load a file…
              <input type="file" accept=".txt,.csv,.tsv,.md" className="hidden" onChange={async (e) => setPaste((await e.target.files?.[0]?.text()) ?? "")} />
            </label>
            <button type="button" className={btn} onClick={() => setPaste(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {find && (
        <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
          <p className="text-sm text-neutral-500">A local model (Ollama) reads the text and suggests names; the text isn't sent online for this.</p>
          {"sha" in find || (find.text && busy === null) ? null : (
            <>
              <textarea
                value={findText}
                onChange={(e) => setFindText(e.target.value)}
                rows={5}
                placeholder="Paste text, or load a document"
                className={`${input} text-sm`}
              />
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnPrimary} disabled={!findText.trim()} onClick={() => setFind({ text: findText })}>
                  Find names
                </button>
                <label className={`${btn} cursor-pointer`}>
                  {busy ?? "Load a document (PDF, Word, text)…"}
                  <input
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      void run(async () => {
                        setBusy("Reading the file…");
                        try {
                          const r = await api.uploadFiles([f]);
                          const sha = r.files?.[0]?.sha;
                          if (!sha) throw new Error(r.errors?.[0] ?? r.error ?? "upload failed");
                          for (let i = 0; i < 120; i++) {
                            const info = await api.upload(sha);
                            if (info.status === "ready") break;
                            if (info.status === "error") throw new Error(info.error ?? "couldn't read the file");
                            await new Promise((res) => setTimeout(res, 1000));
                          }
                          setFind({ sha });
                        } finally {
                          setBusy(null);
                        }
                      });
                    }}
                  />
                </label>
              </div>
            </>
          )}
          {("sha" in find || find.text) && (
            <SuggestPanel
              source={find}
              onDone={() => {
                setFind(null);
                setFindText("");
              }}
            />
          )}
        </div>
      )}

      {names.data && <PatternsSection view={names.data} onError={setError} />}

      <h3 className="-mb-3 text-sm font-semibold">Names</h3>
      <div className="overflow-x-auto">
        {list.length === 0 ? (
          <div className="text-sm text-neutral-500">No names yet.</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-neutral-500">
                <th className="pb-1 pr-2 font-normal">Name</th>
                <th className="pb-1 pr-2 font-normal">Also written as</th>
                <th className="pb-1 pr-2 font-normal">Kind</th>
                <th className="pb-1 pr-2 font-normal">Sent as</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <NameRow key={e.name} e={e} />
              ))}
            </tbody>
          </table>
        )}
      </div>

      <FoundNamesSection onError={setError} />

      <div>
        <button type="button" className={btn} onClick={() => setShowFile((v) => !v)}>
          {showFile ? "Hide pseudonyms.yaml" : "Edit pseudonyms.yaml"}
        </button>
        {showFile && <FileEditor path="pseudonyms.yaml" className="mt-2 h-72" onSaved={() => void qc.invalidateQueries({ queryKey: ["pseudonyms"] })} />}
      </div>
    </div>
  );
}

const PATTERN_LABEL: Array<[keyof Omit<MaskPatterns, "custom">, string, string]> = [
  ["email", "Email addresses", "anna@example.com → [EMAIL_1]"],
  ["phone", "Phone numbers", "+49 761 1234567, 0761 1234567 → [PHONE_1]"],
  ["iban", "IBANs", "checked by their checksum → [IBAN_1]"],
  ["card", "Card numbers", "checked by the Luhn checksum → [CARD_1]"],
  ["ip", "IP addresses", "192.168.1.20 → [IP_1]"],
  ["address", "Street addresses", "Musterstraße 12, 79098 Freiburg · 221B Baker Street · 12 rue de la Paix → [ADDRESS_1]"],
  ["birthdate", "Birth dates", "born 3 May 1985, geb. 03.05.1985, né le 3 mai 1985 → [BIRTHDATE_1]; other dates stay"],
];

/** What the patterns that are on mask, for the chat menu: "email addresses, phone numbers, KD number". */
function patternNames(p: MaskPatterns): string[] {
  return [...PATTERN_LABEL.filter(([k]) => p[k]).map(([, label]) => label.replace(/^[A-Z][a-z]/, (m) => m.toLowerCase())), ...p.custom.map((c) => c.label)];
}

/** Identifiers masked by pattern: the built-in ones, your own, and a box to try text. */
function PatternsSection({ view, onError }: { view: { patterns: MaskPatterns; patternErrors: string[] }; onError: (e: string | null) => void }) {
  const qc = useQueryClient();
  const p = view.patterns;
  const [label, setLabel] = useState("");
  const [regex, setRegex] = useState("");
  const [sample, setSample] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const save = async (next: MaskPatterns) => {
    onError(null);
    try {
      qc.setQueryData(["pseudonyms"], await api.setMaskPatterns(next));
    } catch (err) {
      onError((err as Error).message);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the preview follows the saved patterns too
  useEffect(() => {
    if (!sample.trim()) {
      setPreview(null);
      return;
    }
    const t = setTimeout(
      () =>
        void api.previewPseudonyms(sample).then(
          (r) => setPreview(r.text),
          () => setPreview(null),
        ),
      300,
    );
    return () => clearTimeout(t);
  }, [sample, view]);
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Identifiers found by pattern</h3>
      <div className="grid gap-1 sm:grid-cols-2">
        {PATTERN_LABEL.map(([k, name, hint]) => (
          <label key={k} className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={p[k]} onChange={(e) => void save({ ...p, [k]: e.target.checked })} />
            <span>
              {name}
              <span className="block text-xs text-neutral-500">{hint}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="text-sm">Your own patterns</div>
      {p.custom.map((c, i) => (
        <div key={`${c.label}-${i}`} className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[8rem] font-medium">{c.label}</span>
          <code className="min-w-0 flex-1 truncate text-xs">{c.regex}</code>
          <button
            type="button"
            className="text-xs text-neutral-400 hover:text-red-600"
            onClick={() => void save({ ...p, custom: p.custom.filter((_, k) => k !== i) })}
          >
            Remove
          </button>
        </div>
      ))}
      {view.patternErrors.map((e) => (
        <div key={e} className="text-xs text-red-600">
          {e}
        </div>
      ))}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!label.trim() || !regex.trim()) return;
          try {
            new RegExp(regex, "u");
          } catch (err) {
            onError(`That pattern doesn't work: ${(err as Error).message}`);
            return;
          }
          void save({ ...p, custom: [...p.custom, { label: label.trim(), regex }] }).then(() => {
            setLabel("");
            setRegex("");
          });
        }}
      >
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Label, e.g. Customer number"
          aria-label="Pattern label"
          className={`${input} w-48`}
        />
        <input
          value={regex}
          onChange={(e) => setRegex(e.target.value)}
          placeholder="Regular expression, e.g. KD-\d{6}"
          aria-label="Pattern"
          className={`${input} min-w-0 flex-1 font-mono text-xs`}
        />
        <button type="submit" className={btn} disabled={!label.trim() || !regex.trim()}>
          Add pattern
        </button>
      </form>
      <div className="flex flex-col gap-1">
        <textarea
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          rows={2}
          placeholder="Try it: type text with names, emails, phone numbers…"
          className={`${input} text-sm`}
        />
        {preview !== null && (
          <div className="rounded-lg bg-neutral-50 px-2 py-1.5 font-mono text-xs dark:bg-neutral-800/60">
            <span className="text-neutral-500">Sent as: </span>
            {preview}
          </div>
        )}
      </div>
    </section>
  );
}
