// The assistant's check of an answer (ROAD.md M45): which of its sentences cite the user's own facts
// (the graph part and what integrations add, by source number) or memory, which cite only the web,
// and which nothing backs. It reads citations, not meaning: a sentence that cites a fact counts as
// backed; the model is told to cite every fact, so a sentence without one is what it added itself.
import type { AssistantReport, WebSource } from "@myllama/core";

type Checked = Pick<AssistantReport, "used" | "sentences" | "unbacked" | "web" | "declined">;

const DECLINED =
  /\b(can(?:no|')t|cannot|unable to) (?:answer|tell|say|find|see|check|access)\b|\b(?:don't|do not) have (?:any )?(?:information|facts|data|details)\b|\bnothing in (?:your|the) (?:facts|graph|notes|calendar|memory)\b|\bnot in (?:your|the) (?:facts|graph|calendar|memory)\b/i;
const MEMORY = /[([](?:from )?memory[)\]]/i;
/** offers and remarks about the conversation, and statements of what the facts lack: not claims to back */
const META =
  /^(?:if you\b|would you\b|do you want\b|want me\b|let me\b|i can\b|i could\b|shall i\b|should i\b|feel free\b|happy to\b|here(?:'s| is| are) what\b)|\bwhat(?:'s| is) missing\b|\bthere(?:'s| is| are) no\b|\bno (?:record|figure|mention|entry|information|data)\b|\bnothing (?:in|about|on)\b|\bfound (?:no|nothing)\b|\ba local model\b|\b(?:isn't|is not|aren't|are not) (?:recorded|mentioned|in your)\b/i;
/** lower-case, without accents: "Müller" matches "Muller" */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The sentences of an answer, with the citations that follow a sentence's end kept with it. */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  const body = text.replace(/```[\s\S]*?```/g, " ").replace(/<think>[\s\S]*?<\/think>/g, " ");
  for (const raw of body.split("\n")) {
    if (/^\s*\|?\s*:?-{3,}/.test(raw)) continue; // a table's rule
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, "")
      .replace(/\*\*|__|`/g, "")
      .replace(/\|/g, " ")
      // "… °C. [3]" → "… °C [3]."
      .replace(/([.!?])\s*((?:\[\d+\]\s*)+)/g, " $2$1 ")
      .trim();
    if (!line) continue;
    for (const s of line.split(/(?<=[.!?])\s+(?=[^\s])/)) if (s.trim()) out.push(s.trim());
  }
  return out;
}

/** Whether a sentence states something (not a heading-like lead-in, a question or a few words). */
const states = (s: string) => /\p{L}/u.test(s) && s.split(/\s+/).length >= 4 && !/[?:]$/.test(s.replace(/\s*(?:\[\d+\]\s*)+$/, ""));

/**
 * Check an answer: `sources` are its numbered sources, `facts` the numbers that are the user's own
 * facts (the rest came from the web), `entities` what the graph part was about.
 */
export function checkAnswer(text: string, o: { sources: WebSource[]; facts?: { first: number; last: number } | null; entities?: string[] }): Checked {
  const isFact = (n: number) => !!o.facts && n >= o.facts.first && n <= o.facts.last && n <= o.sources.length;
  const isWeb = (n: number) => n >= 1 && n <= o.sources.length && !isFact(n);
  const unbacked: string[] = [];
  const cited = new Set<number>();
  const backedText: string[] = [];
  let sentences = 0;
  let web = 0;
  let memory = false;
  const declined = DECLINED.test(text);
  for (const s of sentencesOf(text)) {
    // an offer or a remark on what's missing isn't a claim, unless it cites a fact ("no meeting on Sunday [5]")
    if (!states(s) || DECLINED.test(s) || (META.test(s) && !/\[\d+\]/.test(s))) continue;
    sentences++;
    const nums = [...s.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
    const facts = nums.filter(isFact);
    for (const n of facts) cited.add(n);
    if (MEMORY.test(s)) memory = true;
    if (facts.length || MEMORY.test(s)) backedText.push(s);
    else if (nums.some(isWeb)) web++;
    else unbacked.push(s.replace(/\s*(?:\[\d+\]\s*)+/g, " ").trim());
  }
  const backed = fold(backedText.join(" "));
  return {
    used: {
      entities: (o.entities ?? []).filter((e) => e.length >= 2 && backed.includes(fold(e))),
      sources: [...cited].sort((a, b) => a - b).map((n) => ({ n, title: o.sources[n - 1]?.title ?? `source ${n}` })),
      memory,
    },
    sentences,
    unbacked: unbacked.slice(0, 12),
    web,
    declined,
  };
}

/** The assistant's instructions for a chat (placed with the system prompt). */
export function strictInstructions(today: Date): string {
  const date = today.toLocaleDateString("en-GB", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  return [
    "# Answer only from the user's facts",
    "",
    "You are the user's personal assistant. Answer only from their own facts: the knowledge graph and other facts given below (each with a source number), the memory sections, and what was said earlier in this chat. Don't use general knowledge or guesses for anything about the user's world.",
    "",
    "- Back every sentence that states a fact with the number of its source, like [2]. A fact from a memory section gets (memory) instead.",
    "- The quotes after a fact are from its sources: details (amounts, dates) can come from them.",
    "- If the facts don't answer the question, or answer only part of it, say so plainly (\"I can't answer that from your facts\") and say what is missing. Never fill a gap with what is likely.",
    "- You may combine, count and compare facts, and work out dates; say when you do.",
    "- Web results, if any, are not the user's facts: say when something comes only from the web.",
    "",
    `Today is ${date}.`,
  ].join("\n");
}
