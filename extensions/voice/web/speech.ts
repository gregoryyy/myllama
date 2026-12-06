// Read aloud: answers spoken with the browser's voices (on macOS the system voices, which run on this
// computer) or with Kokoro's neural voices, made by myllama's Python worker on this computer (M24).
// Code, tables and links are left out; the rest is spoken a sentence at a time, so Stop is immediate,
// long answers don't get cut off, and an answer can be read while it is still being written. Online
// voices (Chrome's "Google …" voices send the text to Google) are only used when you pick one.
import type { KokoroVoice } from "@myllama/core";
import { useSyncExternalStore } from "react";
import { storage } from "@myllama/ui/util";
import { fetchApi } from "@myllama/ui/request";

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

/** Sentences (long ones split at commas), for speaking one at a time. A full stop only ends a sentence
 * before a space or the end, so "3.5" and "e.g.x" stay whole. */
export function sentences(text: string, max = 240): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n{2,}|\n(?=\S)/)) {
    const p = para.replace(/\s+/g, " ").trim();
    if (!p) continue;
    for (const s of p.split(/(?<=[.!?…]["'”’)]?)\s+/)) {
      if (s.length <= max) {
        if (s) out.push(s);
        continue;
      }
      let cur = "";
      for (const part of s.split(/(?<=[,;:])\s+/)) {
        if (cur && cur.length + part.length > max) {
          out.push(cur.trim());
          cur = "";
        }
        cur += `${part} `;
      }
      if (cur.trim()) out.push(cur.trim());
    }
  }
  return out;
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
  /** a voice's voiceURI, "kokoro:<voice>", or null: a voice on this computer that speaks the answer's language */
  voice: string | null;
  /** 0.5 … 2 */
  rate: number;
  /** with the automatic choice, use a Kokoro voice when Kokoro is set up and speaks the language */
  kokoro: boolean;
}

export function readAloudSettings(): ReadAloudSettings {
  try {
    const v = JSON.parse(storage.get(KEY) ?? "{}") as Partial<ReadAloudSettings>;
    return {
      voice: typeof v.voice === "string" ? v.voice : null,
      rate: typeof v.rate === "number" && v.rate >= 0.5 && v.rate <= 2 ? v.rate : 1,
      kokoro: v.kokoro !== false,
    };
  } catch {
    return { voice: null, rate: 1, kokoro: true };
  }
}

export function saveReadAloudSettings(s: ReadAloudSettings): void {
  storage.set(KEY, JSON.stringify(s));
}

const systemSpeech = () => typeof window !== "undefined" && "speechSynthesis" in window;
export const canSpeak = () => systemSpeech() || kokoroList.length > 0;

// macOS novelty voices (sound effects, not for reading) and the older Eloquence voices
const NOVELTY = new Set([
  "Albert",
  "Bad News",
  "Bahh",
  "Bells",
  "Boing",
  "Bubbles",
  "Cellos",
  "Good News",
  "Jester",
  "Organ",
  "Superstar",
  "Trinoids",
  "Whisper",
  "Wobble",
  "Zarvox",
  "Fred",
  "Junior",
  "Ralph",
  "Kathy",
]);
const ELOQUENCE = /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/;
const quality = (v: SpeechSynthesisVoice) => (/premium/i.test(v.name) ? 0 : /enhanced|neural|natural/i.test(v.name) ? 1 : ELOQUENCE.test(v.name) ? 3 : 2);
export const isNovelty = (v: SpeechSynthesisVoice) => NOVELTY.has(v.name.replace(/\s*\(.*\)$/, ""));

/** Voices on this computer first, better ones (Premium, Enhanced) first, novelty voices last. */
export function voices(): SpeechSynthesisVoice[] {
  if (!systemSpeech()) return [];
  return [...speechSynthesis.getVoices()].sort(
    (a, b) =>
      Number(!a.localService) - Number(!b.localService) ||
      Number(isNovelty(a)) - Number(isNovelty(b)) ||
      quality(a) - quality(b) ||
      a.name.localeCompare(b.name),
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

// ---- Kokoro (M24): the voices come from GET /api/ext/voice

let kokoroList: KokoroVoice[] = [];
export function setKokoroVoices(list: KokoroVoice[]): void {
  kokoroList = list;
}
export const kokoroVoices = () => kokoroList;

/** Kokoro's voice for a language, when it has one: American English unless you use British English. */
const KOKORO_DEFAULT: Record<string, string> = {
  fr: "ff_siwis",
  es: "ef_dora",
  it: "if_sara",
  pt: "pf_dora",
  ja: "jf_alpha",
  zh: "zf_xiaobei",
  hi: "hf_alpha",
};

type Engine = { kind: "system"; voice: SpeechSynthesisVoice | null } | { kind: "kokoro"; id: string };

/** How to speak this text: the chosen voice, else Kokoro (when it's set up and speaks the language), else a system voice. */
export function engineFor(text: string, s = readAloudSettings()): Engine {
  if (s.voice?.startsWith("kokoro:")) {
    const id = s.voice.slice(7);
    if (kokoroList.some((v) => v.id === id)) return { kind: "kokoro", id };
  } else if (s.voice) {
    return { kind: "system", voice: voiceFor(text, s) };
  }
  if (s.kokoro && kokoroList.length) {
    const lang = guessLanguage(text) ?? navigator.language.slice(0, 2).toLowerCase();
    const id = lang === "en" ? (/^en-(gb|ie|au|nz)/i.test(navigator.language) ? "bf_emma" : "af_heart") : KOKORO_DEFAULT[lang];
    if (id && kokoroList.some((v) => v.id === id)) return { kind: "kokoro", id };
  }
  return { kind: "system", voice: voiceFor(text, { ...s, voice: s.voice?.startsWith("kokoro:") ? null : s.voice }) };
}

// ---- what was said lately, so a microphone that hears the speaker can tell (M24)

const said: Array<{ text: string; at: number }> = [];
const wordsOf = (t: string) => t.toLowerCase().match(/\p{L}[\p{L}\p{N}']*/gu) ?? [];

export function noteSaid(text: string): void {
  said.push({ text, at: Date.now() });
  if (said.length > 40) said.splice(0, said.length - 40);
}

/** Does this transcript sound like what was read aloud in the last `ms` (the speaker heard by the microphone)? */
export function isEcho(transcript: string, ms = 20_000): boolean {
  const heard = wordsOf(transcript);
  if (!heard.length) return true;
  const recent = new Set(said.filter((x) => Date.now() - x.at < ms).flatMap((x) => wordsOf(x.text)));
  if (!recent.size) return false;
  const hits = heard.filter((w) => recent.has(w)).length;
  return hits / heard.length >= 0.6;
}

// ---- one reader at a time

/** Reads markdown aloud a sentence at a time; while an answer streams, `update` hands it the text so
 * far and it reads the sentences that are complete. */
export class Reader {
  private list: string[] = [];
  private next = 0;
  private final = false;
  private playing = false;
  private stopped = false;
  private engine: Engine | null = null;
  private audio: HTMLAudioElement | null = null;
  private prepared = new Map<number, Promise<string | null>>();
  private ducked = false;

  constructor(
    readonly id: string,
    private readonly s: ReadAloudSettings,
    private readonly onEnd?: () => void,
  ) {}

  /** the markdown so far; `final` when it's complete */
  update(md: string, final: boolean): void {
    if (this.stopped) return;
    const text = speakable(md);
    const all = sentences(text);
    // the last sentence may still be growing
    const upto = final ? all.length : Math.max(0, all.length - 1);
    if (!this.engine && (final || text.length >= 80)) this.engine = engineFor(text, this.s);
    if (upto > this.list.length || final) this.list = all.slice(0, Math.max(upto, this.next));
    this.final = final;
    this.pump();
  }

  private held = false;

  /** you steered the answer: stop reading until it takes what you said (`resumeFrom`) */
  hold(): void {
    this.held = true;
    this.prepared.clear();
    this.cut();
    this.playing = false;
  }

  /** read on from where the answer took your steering (`md`: the answer up to there) */
  resumeFrom(md: string): void {
    this.held = false;
    this.prepared.clear();
    this.next = Math.max(this.next, sentences(speakable(md)).length);
    this.pump();
  }

  /** quieter while you may be talking over it (Kokoro only; system voices can't change volume mid-sentence) */
  duck(on: boolean): void {
    this.ducked = on;
    if (this.audio) this.audio.volume = on ? 0.25 : 1;
  }

  get active(): boolean {
    return !this.stopped && (this.held || this.playing || this.next < this.list.length || !this.final);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cut();
    for (const p of this.prepared.values()) void p.then((u) => u && URL.revokeObjectURL(u));
    this.prepared.clear();
  }

  private cut(): void {
    if (this.audio) {
      this.audio.onended = null;
      this.audio.pause();
      this.audio = null;
    }
    if (this.engine?.kind === "system" && systemSpeech()) speechSynthesis.cancel();
  }

  private prepare(i: number): Promise<string | null> {
    const e = this.engine;
    if (e?.kind !== "kokoro" || i >= this.list.length) return Promise.resolve(null);
    let p = this.prepared.get(i);
    if (!p) {
      p = fetchApi("/api/ext/voice/speak", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: this.list[i], voice: e.id, speed: this.s.rate }),
      })
        .then(async (r) => (r.ok ? URL.createObjectURL(await r.blob()) : null))
        .catch(() => null);
      this.prepared.set(i, p);
    }
    return p;
  }

  private pump(): void {
    if (this.stopped || this.playing || this.held || !this.engine) return;
    if (this.next >= this.list.length) {
      if (this.final) this.finish();
      return;
    }
    const i = this.next++;
    const text = this.list[i]!;
    this.playing = true;
    noteSaid(text);
    const done = () => {
      if (this.stopped) return;
      this.playing = false;
      this.pump();
    };
    const e = this.engine;
    if (e.kind === "kokoro") {
      // make the next sentence while this one plays
      void this.prepare(i + 1);
      void this.prepare(i).then((url) => {
        this.prepared.delete(i);
        if (this.stopped || this.next !== i + 1) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        if (!url) return this.system(text, null, done);
        const a = new Audio(url);
        a.volume = this.ducked ? 0.25 : 1;
        this.audio = a;
        const end = () => {
          URL.revokeObjectURL(url);
          if (this.audio === a) this.audio = null;
          done();
        };
        a.onended = end;
        a.onerror = end;
        void a.play().catch(end);
      });
    } else this.system(text, e.voice, done);
  }

  private system(text: string, voice: SpeechSynthesisVoice | null, done: () => void): void {
    if (!systemSpeech()) {
      done();
      return;
    }
    const u = new SpeechSynthesisUtterance(text);
    const v = voice ?? voiceFor(text, { ...this.s, voice: null });
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    }
    u.rate = this.s.rate;
    u.onend = done;
    u.onerror = (ev) => {
      if (ev.error === "interrupted" || ev.error === "canceled") return;
      done();
    };
    speechSynthesis.speak(u);
  }

  private finish(): void {
    this.stopped = true;
    if (current === this) {
      current = null;
      emit();
    }
    this.onEnd?.();
  }
}

let current: Reader | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export function stopSpeaking(): void {
  const r = current;
  current = null;
  r?.stop();
  if (systemSpeech()) speechSynthesis.cancel();
  if (r) emit();
}

/** Start reading; hand it text with `update` (for an answer that is still being written). `id` names what is speaking. */
export function startReading(id: string, s = readAloudSettings(), onEnd?: () => void): Reader {
  stopSpeaking();
  const r = new Reader(id, s, onEnd);
  current = r;
  emit();
  return r;
}

/** Speak `md` (markdown); `id` names what is speaking, so its button can show Stop. */
export function speak(id: string, md: string, s = readAloudSettings()): void {
  startReading(id, s).update(md, true);
}

export const currentReader = () => current;

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Is `id` being read aloud; toggle starts or stops it. */
export function useReadAloud(id: string, md: string) {
  const speaking = useSyncExternalStore(subscribe, () => current?.id === id);
  return { speaking, toggle: () => (speaking ? stopSpeaking() : speak(id, md)) };
}
