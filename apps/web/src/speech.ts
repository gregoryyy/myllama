// Read aloud: answers spoken with the browser's voices (on macOS the system voices, which run on this
// computer). Code, tables and links are left out; the rest is spoken a sentence or two at a time, so
// Stop is immediate and long answers don't get cut off. Online voices (Chrome's "Google …" voices send
// the text to Google) are only used when you pick one in Settings → Voice.
import { useSyncExternalStore } from "react";
import { storage } from "./util.ts";

const KEY = "myllama.readAloud";

/** Markdown as text worth speaking: no code, tables, math, links or citation markers; pauses after headings and items. */
export function speakable(md: string): string {
  return md
    .replace(/<(think|thinking|edit|document|artifact)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, " ")
    .replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(/<?https?:\/\/[^\s>)]*[^\s>).,;:!?]>?/g, " ")
    .replace(/[ \t]*\[\^?\d+(?:[,–-]\s*\d+)*\]/g, "")
    .replace(/<[^>\n]+>/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+(.+?)\s*#*$/gm, (_, h: string) => `${h.replace(/[.:!?]$/, "")}.`)
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/gm, (_, item: string) => (/[.:;!?]$/.test(item.trim()) ? item : `${item.trim()}.`))
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, " ")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s.,;:!?)]|$)/gm, "$1$2")
    .replace(/\$([^$\n]+)\$/g, "$1")
    .replace(/[ \t]+/g, " ")
    .replace(/ +([.,;:!?])/g, "$1")
    .replace(/^ +| +$/gm, "")
    .replace(/\n{2,}/g, "\n\n")
    .trim();
}

/** Pieces of at most about `max` characters, split at paragraphs, then sentences, then commas. */
export function chunks(text: string, max = 220): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n{2,}|\n(?=\S)/)) {
    const p = para.replace(/\s+/g, " ").trim();
    if (!p) continue;
    let cur = "";
    for (const s of p.match(/[^.!?…]+(?:[.!?…]+["'”’)]*\s*|$)/g) ?? [p]) {
      const parts = s.length > max ? s.split(/(?<=[,;:])\s+/) : [s];
      for (const part of parts) {
        if (cur && cur.length + part.length > max) {
          out.push(cur.trim());
          cur = "";
        }
        cur += part;
      }
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out;
}

// Common words of a few languages, to pick a voice that speaks the answer's language.
const WORDS: Record<string, string[]> = {
  en: ["the", "and", "is", "of", "to", "in", "that", "it", "for", "with", "you", "this", "are"],
  de: ["der", "die", "und", "ist", "das", "nicht", "mit", "ein", "eine", "zu", "auf", "für", "sie", "ich", "auch"],
  fr: ["le", "la", "les", "et", "est", "des", "une", "pour", "dans", "que", "pas", "vous", "avec", "sur"],
  es: ["el", "los", "las", "es", "que", "una", "por", "para", "con", "del", "pero", "como", "muy", "está"],
  it: ["il", "che", "è", "di", "della", "per", "una", "sono", "non", "con", "gli", "anche", "questo"],
  nl: ["de", "het", "een", "en", "van", "is", "niet", "dat", "op", "voor", "met", "zijn", "ook"],
  pt: ["o", "os", "não", "uma", "para", "com", "do", "da", "que", "mais", "como", "está", "são"],
};

/** The answer's language (a two-letter code), or null when it isn't clear. */
export function guessLanguage(text: string): string | null {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 3) return null;
  let best: string | null = null;
  let bestScore = 0;
  for (const [lang, list] of Object.entries(WORDS)) {
    const set = new Set(list);
    const score = words.reduce((n, w) => n + (set.has(w) ? 1 : 0), 0) / words.length;
    if (score > bestScore) [best, bestScore] = [lang, score];
  }
  return bestScore >= 0.04 ? best : null;
}

export interface ReadAloudSettings {
  /** a voice's voiceURI, or null: a voice on this computer that speaks the answer's language */
  voice: string | null;
  /** 0.5 … 2 */
  rate: number;
}

export function readAloudSettings(): ReadAloudSettings {
  try {
    const v = JSON.parse(storage.get(KEY) ?? "{}") as Partial<ReadAloudSettings>;
    return { voice: typeof v.voice === "string" ? v.voice : null, rate: typeof v.rate === "number" && v.rate >= 0.5 && v.rate <= 2 ? v.rate : 1 };
  } catch {
    return { voice: null, rate: 1 };
  }
}

export function saveReadAloudSettings(s: ReadAloudSettings): void {
  storage.set(KEY, JSON.stringify(s));
}

export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;

// macOS novelty voices (sound effects, not for reading) and the older Eloquence voices
const NOVELTY = new Set(["Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Good News", "Jester", "Organ", "Superstar", "Trinoids", "Whisper", "Wobble", "Zarvox", "Fred", "Junior", "Ralph", "Kathy"]);
const ELOQUENCE = /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/;
const quality = (v: SpeechSynthesisVoice) => (/premium/i.test(v.name) ? 0 : /enhanced|neural|natural/i.test(v.name) ? 1 : ELOQUENCE.test(v.name) ? 3 : 2);
export const isNovelty = (v: SpeechSynthesisVoice) => NOVELTY.has(v.name.replace(/\s*\(.*\)$/, ""));

/** Voices on this computer first, better ones (Premium, Enhanced) first, novelty voices last. */
export function voices(): SpeechSynthesisVoice[] {
  if (!canSpeak()) return [];
  return [...speechSynthesis.getVoices()].sort(
    (a, b) => Number(!a.localService) - Number(!b.localService) || Number(isNovelty(a)) - Number(isNovelty(b)) || quality(a) - quality(b) || a.name.localeCompare(b.name),
  );
}

const norm = (lang: string) => lang.toLowerCase().replace("_", "-");

/** The voice for this text: the chosen one, else the best voice on this computer for its language (else the browser's default). */
export function voiceFor(text: string, s = readAloudSettings()): SpeechSynthesisVoice | null {
  const all = voices();
  if (s.voice) {
    const chosen = all.find((v) => v.voiceURI === s.voice);
    if (chosen) return chosen;
  }
  const local = all.filter((v) => v.localService && !isNovelty(v));
  const lang = guessLanguage(text) ?? navigator.language.slice(0, 2).toLowerCase();
  const ui = norm(navigator.language);
  const forLang = local
    .filter((v) => norm(v.lang).startsWith(lang))
    // the region you use (en-GB voices for en-GB), else the language's home region (fr-FR, not fr-CA), then quality, then the system's default
    .sort(
      (a, b) =>
        Number(norm(b.lang) === ui) - Number(norm(a.lang) === ui) ||
        Number(norm(b.lang) === `${lang}-${lang}`) - Number(norm(a.lang) === `${lang}-${lang}`) ||
        quality(a) - quality(b) ||
        Number(b.default) - Number(a.default),
    );
  return forLang[0] ?? local.find((v) => v.default) ?? null;
}

// ---- one answer speaks at a time

let speakingId: string | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};
let run = 0;

export function stopSpeaking(): void {
  run++;
  if (canSpeak()) speechSynthesis.cancel();
  if (speakingId !== null) {
    speakingId = null;
    emit();
  }
}

/** Speak `md` (markdown); `id` names what is speaking, so its button can show Stop. */
export function speak(id: string, md: string, s = readAloudSettings()): void {
  stopSpeaking();
  if (!canSpeak()) return;
  const text = speakable(md);
  const pieces = chunks(text);
  if (!pieces.length) return;
  const voice = voiceFor(text, s);
  const mine = ++run;
  speakingId = id;
  emit();
  let i = 0;
  const next = () => {
    if (mine !== run) return;
    if (i >= pieces.length) {
      speakingId = null;
      emit();
      return;
    }
    const u = new SpeechSynthesisUtterance(pieces[i++]!);
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    }
    u.rate = s.rate;
    u.onend = next;
    u.onerror = (e) => {
      if (e.error === "interrupted" || e.error === "canceled") return;
      next();
    };
    speechSynthesis.speak(u);
  };
  next();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Is `id` being read aloud; toggle starts or stops it. */
export function useReadAloud(id: string, md: string) {
  const speaking = useSyncExternalStore(subscribe, () => speakingId === id);
  return { speaking, toggle: () => (speaking ? stopSpeaking() : speak(id, md)) };
}
