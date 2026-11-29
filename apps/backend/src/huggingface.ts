// GGUF models from Hugging Face (ROAD.md §3 M25): Ollama pulls `hf.co/<user>/<repo>:<quant>` itself;
// this reads a repository's file list from Hugging Face's API to show which quantizations it has, how
// big each is, and whether a vision projector (mmproj) comes along. Only metadata is fetched here.
import type { HfGgufRepo } from "@myllama/core";

/** "user/repo" from what someone pastes: a huggingface.co or hf.co URL, `hf.co/user/repo:Q4_K_M`, or `user/repo`. */
export function parseHfRepo(input: string): { repo: string; quant: string | null } | null {
  const s = input
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/^(www\.)?(huggingface\.co|hf\.co)\//, "");
  const m = /^([\w.-]+)\/([\w.-]+?)(?::([\w.-]+))?(?:\/(?:tree|blob|resolve)\/.*)?\/?$/.exec(s);
  if (!m || m[1] === "api" || m[1] === "models") return null;
  return { repo: `${m[1]}/${m[2]}`, quant: m[3] ?? null };
}

/** The quantization in a GGUF file name ("Model-Q4_K_M.gguf", "model.IQ4_XS-00001-of-00002.gguf", "model-f16.gguf"). */
export function quantOf(file: string): string | null {
  const m = /[-._]((?:UD-)?(?:I?Q\d[\w]*?|[BF]F?16|F32|BF16))(?:-\d{5}-of-\d{5})?\.gguf$/i.exec(file.split("/").pop() ?? "");
  return m ? m[1]!.toUpperCase() : null;
}

interface Sibling {
  rfilename: string;
  size?: number;
  lfs?: { size?: number };
}

/** The GGUF quantizations and the projector in a repository's file list. */
export function ggufsOf(repo: string, siblings: Sibling[]): Pick<HfGgufRepo, "quants" | "projector"> {
  const quants = new Map<string, { size: number; files: number }>();
  const projectors: Array<{ file: string; size: number }> = [];
  for (const s of siblings) {
    if (!/\.gguf$/i.test(s.rfilename)) continue;
    const size = s.size ?? s.lfs?.size ?? 0;
    if (/mmproj/i.test(s.rfilename)) {
      projectors.push({ file: s.rfilename, size });
      continue;
    }
    const q = quantOf(s.rfilename);
    if (!q) continue;
    const cur = quants.get(q) ?? { size: 0, files: 0 };
    quants.set(q, { size: cur.size + size, files: cur.files + 1 });
  }
  // Ollama takes the projector it finds; the smallest is the usual choice, so show that one
  const projector = projectors.sort((a, b) => a.size - b.size)[0] ?? null;
  return {
    quants: [...quants.entries()].sort((a, b) => a[1].size - b[1].size).map(([tag, v]) => ({ tag, ...v, pull: `hf.co/${repo}:${tag}` })),
    projector,
  };
}

/** Look a repository up on Hugging Face. Throws with a sentence a person can act on. */
export async function hfRepo(input: string, fetchImpl: typeof fetch = fetch): Promise<HfGgufRepo> {
  const p = parseHfRepo(input);
  if (!p) throw new Error("Give a Hugging Face repository: user/repo, or its huggingface.co address");
  const res = await fetchImpl(`https://huggingface.co/api/models/${p.repo}?blobs=true`, { signal: AbortSignal.timeout(15_000) });
  if (res.status === 401 || res.status === 404) throw new Error(`${p.repo} isn't on Hugging Face, or it's private`);
  if (!res.ok) throw new Error(`Hugging Face answered ${res.status}`);
  const d = (await res.json()) as { id?: string; gated?: false | string; siblings?: Sibling[] };
  const repo = d.id ?? p.repo;
  const { quants, projector } = ggufsOf(repo, d.siblings ?? []);
  if (!quants.length) throw new Error(`${repo} has no GGUF files (Ollama pulls GGUF models from Hugging Face)`);
  return { repo, url: `https://huggingface.co/${repo}`, quants, projector, gated: d.gated ?? false };
}
