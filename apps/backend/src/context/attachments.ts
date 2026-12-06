// A user message as the model sees it (DESIGN.md §3.1): its attachments (documents inline, cut or
// as handles; images for models that can see; audio as its transcript) in front of its text, and the
// skills a message asks for with `/skill name` or `@name`.
import { type AttachmentRef, type ChatMessage, estimateTokens, MESSAGE_OVERHEAD_TOKENS, type MessageNode } from "@myllama/core";

/** `/skill name rest…` at the start of a message: the skill's name and the rest. */
export function skillCommand(text: string): { name: string; rest: string } | null {
  const m = /^\/skill\s+([A-Za-z0-9][\w-]{0,63})(?:\s+|$)([\s\S]*)$/.exec(text.trimStart());
  return m ? { name: m[1]!, rest: m[2]! } : null;
}

/** `@name` anywhere in a message: the names mentioned (a skill's, when one has that name; M32). */
export function skillMentions(text: string): string[] {
  return [...new Set([...text.matchAll(/(?:^|[\s(])@([A-Za-z0-9][\w-]{0,63})\b/g)].map((m) => m[1]!))];
}

export interface FileResolver {
  text(sha: string): string | null;
  image(sha: string): { mime: string; data: string } | null;
}

/** rough token cost of one image (providers charge roughly this for a typical photo or screenshot) */
export const IMAGE_TOKENS = 1200;

/**
 * A user message as the model sees it: attached documents (extracted markdown, page markers kept)
 * before the text; images as image parts for models that can see, a short note otherwise.
 */
export function userMessage(
  text: string,
  attachments: AttachmentRef[],
  opts: { files?: FileResolver; vision?: boolean; inlineLimit?: number; skillText?: (name: string) => string | null; handleOver?: number },
): { message: ChatMessage; tokens: number } {
  const blocks: string[] = [];
  // `/goal --minutes 5 …`: the model gets the goal itself (the note that makes it a goal comes with the turn)
  text = text.replace(/^\s*\/goal\s+(?:--(?:tokens|minutes|usd)\s+[\d.]+\s+)*/i, "");
  const cmd = opts.skillText ? skillCommand(text) : null;
  const skill = cmd ? opts.skillText!(cmd.name) : null;
  if (cmd && skill)
    text = `${skill}\n\n---\nThe user asked you to use the skill above. Follow it for this message:\n\n${cmd.rest || "(no further text: ask what to do, as the skill says)"}`;
  // `@skill` anywhere in the message (M32): the skills named go in front, like /skill
  const named =
    !cmd && opts.skillText
      ? skillMentions(text).flatMap((n) => {
          const t = opts.skillText!(n);
          return t ? [{ n, t }] : [];
        })
      : [];
  if (named.length)
    text = `${named.map((x) => x.t).join("\n\n---\n")}\n\n---\nThe user mentioned ${named.map((x) => `@${x.n}`).join(", ")}: follow ${named.length > 1 ? "these skills" : "this skill"} (above) for this message:\n\n${text}`;
  const images: NonNullable<ChatMessage["images"]> = [];
  let tokens = 0;
  for (const a of attachments) {
    if (a.kind === "image") {
      const img = opts.vision ? opts.files?.image(a.sha) : null;
      if (img) {
        images.push({ ...img, name: a.name });
        tokens += IMAGE_TOKENS;
      } else blocks.push(`[Image attached: ${a.name}${opts.vision ? "" : " (this model can't see images)"}]`);
      continue;
    }
    if (a.kind === "audio") {
      // transcribed when attached (M31): the words go as text
      const words = opts.files?.text(a.sha);
      blocks.push(
        words?.trim()
          ? `<attachment file="${a.name}" kind="transcript">\nTranscript of the audio file ${a.name} (made on this computer with Whisper; it may mishear names):\n${words.trim()}\n</attachment>`
          : `[Audio file attached: ${a.name} (the model can't listen to it, and it couldn't be transcribed)]`,
      );
      continue;
    }
    let body = opts.files?.text(a.sha);
    const totalChars = body?.length ?? 0;
    if (body === null || body === undefined) {
      blocks.push(`[File attached: ${a.name} (its text isn't available)]`);
      continue;
    }
    const full = estimateTokens(body);
    // retrieval by handles (M21): a big file isn't sent; the model reads the parts it needs
    if (opts.handleOver !== undefined && full > opts.handleOver) {
      blocks.push(
        `<attachment name="${a.name.replace(/"/g, "'")}" document="att:${a.sha.slice(0, 12)}"${a.pages ? ` pages="${a.pages}"` : ""}>[Not included: ≈${full.toLocaleString("en-US")} tokens. Read what you need with outline, read_section or read_pages (document "att:${a.sha.slice(0, 12)}").]</attachment>`,
      );
      continue;
    }
    let note = "";
    if (opts.inlineLimit && full > opts.inlineLimit) {
      // keep whole pages where possible
      const cut = Math.floor((body.length * opts.inlineLimit) / full);
      const pageBreak = body.lastIndexOf("<!-- page ", cut);
      const end = pageBreak > cut * 0.6 ? pageBreak : cut;
      const shownPages = (body.slice(0, end).match(/<!-- page \d+ -->/g) ?? []).length;
      body = body.slice(0, end).trimEnd();
      note = `\n[Truncated: this is the first ${shownPages ? `${shownPages} of ${a.pages ?? "?"} pages` : `${Math.round((end / (totalChars || 1)) * 100)}%`} of the file (≈${opts.inlineLimit.toLocaleString()} of ${full.toLocaleString()} tokens). Say which part you need if the answer isn't here.]`;
    }
    const attrs = [`name="${a.name.replace(/"/g, "'")}"`, a.pages ? `pages="${a.pages}"` : ""].filter(Boolean).join(" ");
    blocks.push(`<attachment ${attrs}>\n${body.trim()}${note}\n</attachment>`);
  }
  const content = blocks.length ? `${blocks.join("\n\n")}\n\n${text}` : text;
  tokens += estimateTokens(content) + MESSAGE_OVERHEAD_TOKENS;
  return { message: { role: "user", content, ...(images.length ? { images } : {}) }, tokens };
}

export function attachmentsOf(n: Pick<MessageNode, "content">): AttachmentRef[] {
  return n.content.flatMap((p) => (p.type === "attachment" ? [p.file] : []));
}
