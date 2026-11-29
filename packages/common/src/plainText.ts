// Markdown reduced to plain text for previews (Starred excerpts, search snippets).

/** Markdown as plain text for a short preview: no markers, links as their text, no citation numbers. */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ") // code blocks
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // links → their text
    .replace(/[ \t]*\[\d+(?:[,–-]\s*\d+)*\]/g, "") // citation markers [1], [2,3]
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "") // headings, quotes, list markers
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*$/gm, " ") // table rules
    .replace(/\|/g, " ")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s.,;:!?)]|$)/gm, "$1$2") // *emphasis*
    .replace(/<[^>]+>/g, " ");
}
