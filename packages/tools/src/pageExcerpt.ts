// The start of a fetched page for a model, with a note that the whole page is in the scratch store.

/** A fetched page as the model gets it in lazy and hybrid modes: the start, and a handle for the rest. */
export function pageExcerpt(page: { url: string; title: string; text: string }, id: number, tokens: number, chars = 3000): string {
  const head = page.text.length > chars ? `${page.text.slice(0, chars).replace(/\s+\S*$/, "")}…` : page.text;
  return `# ${page.title || page.url}\n${page.url}\n\n${head}${page.text.length > chars ? `\n\n[The whole page (≈${tokens.toLocaleString("en-US")} tokens) is saved as scratch:${id}: read more with outline or read_section, or search it with search_scratch.]` : ""}`;
}
